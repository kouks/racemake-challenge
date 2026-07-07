/**
 * Segment the frame stream into laps and decide which are real.
 *
 * The recorder gives us a `lap` counter, but "the counter incremented" is not the same as
 * "a clean flying lap happened". Two laps here are junk for lap-time purposes:
 *   - the first (out-lap) starts mid-track at pos 0.40, we never saw its start/finish line,
 *   - the last (in-lap) has no closing line crossing and the car rolls to a stop.
 * Only laps bracketed by two start/finish crossings can be *timed*, and among those we keep
 * the ones that look like real racing (car never stopped, duration near the median, no
 * telemetry hole across the timing).
 *
 * Lap time is measured at the interpolated start/finish crossing, not at the first/last
 * frame, frames land ~55 ms apart and never exactly on the line, so first/last-frame
 * timing would carry ±55 ms of noise per lap.
 */

import type { DecodedFrame } from "../types.ts";
import { median } from "../util/stats.ts";

/** Thresholds for deciding a lap is a real racing lap. Justified inline. */
export const LAP_RULES = {
  /** Below this the car is effectively stopped (pit/park), not a racing lap. km/h. */
  stoppedSpeed: 5,
  /** A timed lap is an outlier if its duration leaves this band around the median. */
  durationBand: 0.25, // ±25%, wide enough for a slow lap, tight enough to catch a pit/spin
  /** A telemetry gap larger than this is worth flagging as a hole in coverage. ms. */
  gapFlagMs: 1500,
} as const;

export type LapKind = "racing" | "out-lap" | "in-lap" | "outlier";

export interface Lap {
  lapNumber: number;
  frames: DecodedFrame[];
  /** Interpolated start/finish crossing times, if known. ms. */
  startCrossingMs: number | null;
  endCrossingMs: number | null;
  /** Crossing-to-crossing lap time, only when both crossings exist. ms. */
  lapTimeMs: number | null;
  posSpan: number; // max(pos) - min(pos) actually observed
  minSpeed: number;
  /** Largest gap *inside* the lap, a hole in coverage, not necessarily a timing problem. */
  maxGapMs: number;
  /** Largest gap across either start/finish crossing, this is what corrupts the lap time. */
  boundaryGapMs: number;
  /** True when both bounding crossings are tightly sampled, so the lap time is trustworthy. */
  timingConfident: boolean;
  kind: LapKind;
  isRacing: boolean;
  /** Human-readable reasons this lap is / isn't a racing lap. */
  notes: string[];
}

/** Interpolate the start/finish (pos = 1.0 → 0.0) crossing time between two frames. */
function crossingTime(last: DecodedFrame, first: DecodedFrame): number {
  const travelled = 1 - last.pos + first.pos; // normalized distance across the line
  if (travelled <= 0) return first.ts;
  const frac = (1 - last.pos) / travelled;
  return last.ts + frac * (first.ts - last.ts);
}

function maxGap(frames: DecodedFrame[]): number {
  let g = 0;
  for (let i = 1; i < frames.length; i++)
    g = Math.max(g, frames[i]!.ts - frames[i - 1]!.ts);
  return g;
}

/**
 * Group clean frames into laps, compute crossings and times, and classify each lap.
 * Frames must already be decoded and cleaned; they are sorted by ts here defensively.
 */
export function segmentLaps(frames: DecodedFrame[]): Lap[] {
  const sorted = [...frames].sort((a, b) => a.ts - b.ts);

  // Group into contiguous runs of equal lap number (the recorder never revisits a lap).
  const groups: DecodedFrame[][] = [];
  for (const f of sorted) {
    const g = groups[groups.length - 1];
    if (g && g[0]!.lap === f.lap) g.push(f);
    else groups.push([f]);
  }

  // Crossing that *starts* group i is interpolated from the boundary with group i-1.
  const startCrossings: (number | null)[] = groups.map((g, i) => {
    if (i === 0) return null;
    const prev = groups[i - 1]!;
    return crossingTime(prev[prev.length - 1]!, g[0]!);
  });

  /** Sampling gap straddling the boundary that begins group i (last of i-1 → first of i). */
  const boundaryGap = (i: number): number => {
    if (i <= 0 || i >= groups.length) return 0;
    const prev = groups[i - 1]!;
    return groups[i]![0]!.ts - prev[prev.length - 1]!.ts;
  };

  const laps: Lap[] = groups.map((g, i) => {
    const startCrossingMs = startCrossings[i]!;
    const endCrossingMs = i + 1 < groups.length ? startCrossings[i + 1]! : null;
    const lapTimeMs =
      startCrossingMs !== null && endCrossingMs !== null
        ? endCrossingMs - startCrossingMs
        : null;
    const positions = g.map((f) => f.pos);
    const boundaryGapMs = Math.max(boundaryGap(i), boundaryGap(i + 1));
    return {
      lapNumber: g[0]!.lap,
      frames: g,
      startCrossingMs,
      endCrossingMs,
      lapTimeMs,
      posSpan: Math.max(...positions) - Math.min(...positions),
      minSpeed: Math.min(...g.map((f) => f.spd)),
      maxGapMs: maxGap(g),
      boundaryGapMs,
      timingConfident: boundaryGapMs <= LAP_RULES.gapFlagMs,
      kind: "out-lap", // provisional; set below
      isRacing: false,
      notes: [],
    };
  });

  // Median of timed laps sets the outlier band. Falls back gracefully if <1 timed lap.
  const timedTimes = laps
    .filter((l) => l.lapTimeMs !== null)
    .map((l) => l.lapTimeMs!);
  const medTime = timedTimes.length ? median(timedTimes) : NaN;

  for (const lap of laps) {
    const notes: string[] = [];

    if (lap.lapTimeMs === null) {
      // No two crossings → a partial lap. Leading partial = out-lap, trailing = in-lap.
      lap.kind = lap.startCrossingMs === null ? "out-lap" : "in-lap";
      notes.push(
        lap.startCrossingMs === null
          ? `no start/finish crossing before this lap (starts at pos ${lap.frames[0]!.pos.toFixed(2)})`
          : "no closing start/finish crossing (stint ended mid-lap)",
      );
      if (lap.minSpeed <= LAP_RULES.stoppedSpeed)
        notes.push("car came to a stop");
      lap.notes = notes;
      continue;
    }

    // Timed lap: decide whether it's a real racing lap. A racing lap needs a clean, timed
    // flying lap where the car kept moving and the duration isn't a pit/spin outlier. An
    // interior telemetry gap is a coverage caveat, not a disqualifier, the lap time is
    // still measured at the (cleanly sampled) crossings.
    let racing = true;
    if (lap.minSpeed <= LAP_RULES.stoppedSpeed) {
      racing = false;
      notes.push(`car stopped mid-lap (min ${lap.minSpeed.toFixed(0)} km/h)`);
    }
    if (!lap.timingConfident) {
      racing = false;
      notes.push(
        `sampling gap ${Math.round(lap.boundaryGapMs)} ms across a start/finish crossing`,
      );
    }
    if (
      Number.isFinite(medTime) &&
      Math.abs(lap.lapTimeMs - medTime) > LAP_RULES.durationBand * medTime
    ) {
      racing = false;
      notes.push(
        `lap time ${(lap.lapTimeMs / 1000).toFixed(2)} s is an outlier vs median ${(medTime / 1000).toFixed(2)} s`,
      );
    }

    lap.isRacing = racing;
    lap.kind = racing ? "racing" : "outlier";
    if (racing)
      notes.push(`clean racing lap, ${(lap.lapTimeMs / 1000).toFixed(3)} s`);
    if (racing && lap.maxGapMs > LAP_RULES.gapFlagMs) {
      notes.push(`note: ${Math.round(lap.maxGapMs)} ms coverage hole mid-lap`);
    }
    lap.notes = notes;
  }

  return laps;
}

/** The subset of laps that count as real racing laps. */
export function racingLaps(laps: Lap[]): Lap[] {
  return laps.filter((l) => l.isRacing);
}
