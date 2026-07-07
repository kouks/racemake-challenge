/**
 * Localise the lost time and diagnose it.
 *
 * Pick the slowest and fastest racing laps, trace the delta between them, then attribute the
 * time to sections of the track (each corner, and each straight between corners). The section
 * that swallowed the most time is where the lap was lost; we then diagnose that corner by
 * comparing exactly what the two laps did there, speeds, brake, throttle, steering, and emit
 * only statements the frames support.
 */

import type { Lap } from "../laps/segment.ts";
import type { Corner } from "../track/corners.ts";
import { type CornerLapMetrics, cornerLapMetrics } from "./cornerMetrics.ts";
import { type DeltaTrace, deltaOverWindow, deltaTrace } from "./delta.ts";

function fwd(a: number, b: number): number {
  const d = b - a;
  return d >= 0 ? d : d + 1;
}

export interface LossSection {
  kind: "corner" | "straight";
  label: string;
  cornerId: number | null;
  startPos: number;
  endPos: number;
  deltaMs: number; // time lost by the worst lap across this section
}

export interface CornerDiagnosis {
  cornerId: number;
  cornerName: string;
  deltaMs: number; // time lost across the corner arc alone (worst vs best)
  approachDeltaMs: number; // time lost on the straight braking into this corner
  lossMs: number; // deltaMs + approachDeltaMs, the full braking-and-cornering event
  best: CornerLapMetrics | null;
  worst: CornerLapMetrics | null;
  observations: string[]; // grounded factual comparisons
}

export interface LossReport {
  bestLap: number;
  worstLap: number;
  bestTimeMs: number;
  worstTimeMs: number;
  gapMs: number;
  trace: DeltaTrace;
  sections: LossSection[];
  /** Fraction of the total lap-time gap that the primary corner (with its approach) accounts for. */
  primaryShare: number;
  diagnosis: CornerDiagnosis | null; // diagnosis of the corner where the most time was lost
  cornerDiagnoses: CornerDiagnosis[]; // best-vs-worst for every corner, ranked by loss
}

/** Partition the lap into ordered corner and straight sections covering all of [0,1). */
function buildSections(corners: Corner[]): LossSection[] {
  const ordered = [...corners].sort((a, b) => a.startPos - b.startPos);
  const sections: LossSection[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i]!;
    const next = ordered[(i + 1) % ordered.length]!;
    sections.push({
      kind: "corner",
      label: c.name,
      cornerId: c.id,
      startPos: c.startPos,
      endPos: c.endPos,
      deltaMs: 0,
    });
    // straight from this corner's exit to the next corner's turn-in
    if (fwd(c.endPos, next.startPos) > 1e-6) {
      sections.push({
        kind: "straight",
        label: `approach to ${next.name}`,
        cornerId: null,
        startPos: c.endPos,
        endPos: next.startPos,
        deltaMs: 0,
      });
    }
  }
  return sections;
}

function diagnoseCorner(
  corner: Corner,
  approachStartPos: number,
  best: Lap,
  worst: Lap,
  trace: DeltaTrace,
): CornerDiagnosis {
  const b = cornerLapMetrics(best, corner);
  const w = cornerLapMetrics(worst, corner);
  const deltaMs = deltaOverWindow(trace, corner.startPos, corner.endPos);
  const approachDeltaMs = deltaOverWindow(
    trace,
    approachStartPos,
    corner.startPos,
  );
  const observations: string[] = [];

  if (b && w) {
    const dMin = w.minSpeed - b.minSpeed;
    if (Math.abs(dMin) >= 3) {
      observations.push(
        `min speed ${w.minSpeed.toFixed(0)} vs ${b.minSpeed.toFixed(0)} km/h on best (${dMin >= 0 ? "+" : ""}${dMin.toFixed(0)})`,
      );
    }
    if (w.braked && !b.braked) {
      observations.push(
        `braked to ${w.maxBrake.toFixed(2)} where the best lap took it flat (brake ${b.maxBrake.toFixed(2)})`,
      );
    } else if (b.braked && w.braked) {
      const dBrake = w.maxBrake - b.maxBrake;
      if (Math.abs(dBrake) >= 0.1) {
        observations.push(
          `peak brake ${w.maxBrake.toFixed(2)} vs ${b.maxBrake.toFixed(2)}`,
        );
      }
      if (w.brakePos !== null && b.brakePos !== null) {
        const dPos = w.brakePos - b.brakePos;
        if (Math.abs(dPos) >= 0.003) {
          observations.push(
            `began braking ${dPos > 0 ? "later" : "earlier"} (pos ${w.brakePos.toFixed(3)} vs ${b.brakePos.toFixed(3)})`,
          );
        }
      }
    }
    const dEntry = w.entrySpeed - b.entrySpeed;
    if (Math.abs(dEntry) >= 4) {
      observations.push(
        `entry speed ${w.entrySpeed.toFixed(0)} vs ${b.entrySpeed.toFixed(0)} km/h (${dEntry >= 0 ? "+" : ""}${dEntry.toFixed(0)})`,
      );
    }
    const dExit = w.exitSpeed - b.exitSpeed;
    if (Math.abs(dExit) >= 4) {
      observations.push(
        `exit speed ${w.exitSpeed.toFixed(0)} vs ${b.exitSpeed.toFixed(0)} km/h (${dExit >= 0 ? "+" : ""}${dExit.toFixed(0)})`,
      );
    }
    if (w.fullThrottlePos !== null && b.fullThrottlePos !== null) {
      const dPos = w.fullThrottlePos - b.fullThrottlePos;
      if (Math.abs(dPos) >= 0.005) {
        observations.push(
          `back to full throttle ${dPos > 0 ? "later" : "earlier"} (pos ${w.fullThrottlePos.toFixed(3)} vs ${b.fullThrottlePos.toFixed(3)})`,
        );
      }
    }
  }

  return {
    cornerId: corner.id,
    cornerName: corner.name,
    deltaMs,
    approachDeltaMs,
    lossMs: deltaMs + approachDeltaMs,
    best: b,
    worst: w,
    observations,
  };
}

export function localiseLoss(
  racing: Lap[],
  corners: Corner[],
): LossReport | null {
  const timed = racing.filter((l) => l.lapTimeMs !== null);
  if (timed.length < 2 || corners.length === 0) return null;

  const best = timed.reduce((a, b) => (b.lapTimeMs! < a.lapTimeMs! ? b : a));
  const worst = timed.reduce((a, b) => (b.lapTimeMs! > a.lapTimeMs! ? b : a));
  const trace = deltaTrace(best, worst);

  const sections = buildSections(corners);
  for (const s of sections)
    s.deltaMs = deltaOverWindow(trace, s.startPos, s.endPos);

  const gapMs = worst.lapTimeMs! - best.lapTimeMs!;

  // Attribute the straight leading into each corner to that corner: braking too early or hard
  // for Turn N is a Turn N mistake, and it shows up as loss on the approach, not the arc.
  const ordered = [...corners].sort((a, b) => a.startPos - b.startPos);
  const approachStart = new Map<number, number>();
  ordered.forEach((c, i) => {
    const prev = ordered[(i - 1 + ordered.length) % ordered.length]!;
    approachStart.set(c.id, prev.endPos);
  });

  const cornerDiagnoses = corners
    .map((c) => diagnoseCorner(c, approachStart.get(c.id)!, best, worst, trace))
    .sort((a, b) => b.lossMs - a.lossMs);

  const diagnosis = cornerDiagnoses[0] ?? null;

  return {
    bestLap: best.lapNumber,
    worstLap: worst.lapNumber,
    bestTimeMs: best.lapTimeMs!,
    worstTimeMs: worst.lapTimeMs!,
    gapMs,
    trace,
    sections,
    primaryShare: gapMs !== 0 && diagnosis ? diagnosis.lossMs / gapMs : 0,
    diagnosis,
    cornerDiagnoses,
  };
}
