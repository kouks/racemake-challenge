/**
 * How one lap actually drove one corner.
 *
 * These are the raw, per-lap facts a diagnosis is built from: entry/apex/min speed, whether
 * and where the driver braked, and where they got back to full throttle. Every number here
 * traces to specific frames, so anything the radio call says can be checked against it.
 */

import type { Lap } from "../laps/segment.ts";
import type { Corner } from "../track/corners.ts";
import type { DecodedFrame } from "../types.ts";
import { interpolate } from "../util/stats.ts";

/** A driver is "on the brakes" above this pedal fraction. Below it is trail/noise. */
export const BRAKE_ON = 0.1;
/** Throttle at/above this is effectively flat out. */
export const FULL_THROTTLE = 0.95;

export interface CornerLapMetrics {
  lapNumber: number;
  entrySpeed: number; // speed at corner turn-in (km/h)
  apexSpeed: number; // speed at the geometric apex
  minSpeed: number; // slowest point through the corner
  exitSpeed: number; // speed at corner exit
  maxBrake: number; // peak brake pedal in the corner
  braked: boolean; // did the driver actually use the brake here?
  brakePos: number | null; // position brake first came on (null if taken without braking)
  fullThrottlePos: number | null; // position throttle first returned to flat after apex
  peakSteerDeg: number; // peak |steering|, how much lock the driver carried
  apexGear: number; // gear at the slowest point of the corner
}

/** Circular distance a -> b on the unit lap. */
function fwd(a: number, b: number): number {
  const d = b - a;
  return d >= 0 ? d : d + 1;
}

/** Frames of `lap` that fall within corner `c` (circular-aware), ordered by position. */
function cornerFrames(lap: Lap, c: Corner): DecodedFrame[] {
  const span = fwd(c.startPos, c.endPos);
  return lap.frames
    .filter((f) => fwd(c.startPos, f.pos) <= span)
    .sort((a, b) => fwd(c.startPos, a.pos) - fwd(c.startPos, b.pos));
}

function speedAt(frames: DecodedFrame[], pos: number): number {
  const p = frames.map((f) => f.pos);
  const s = frames.map((f) => f.spd);
  return interpolate(p, s, pos);
}

export function cornerLapMetrics(lap: Lap, c: Corner): CornerLapMetrics | null {
  const frames = cornerFrames(lap, c);
  if (frames.length < 2) return null; // this lap doesn't cover the corner (e.g. a hole)

  const speeds = frames.map((f) => f.spd);
  const maxBrake = Math.max(...frames.map((f) => f.brk));
  const braked = maxBrake >= BRAKE_ON;

  const firstBrake = frames.find((f) => f.brk >= BRAKE_ON) ?? null;
  const apexIdx = frames.reduce(
    (best, f, i) => (f.spd < frames[best]!.spd ? i : best),
    0,
  );
  const backToThrottle =
    frames.slice(apexIdx).find((f) => f.thr >= FULL_THROTTLE) ?? null;

  return {
    lapNumber: lap.lapNumber,
    entrySpeed: speedAt(frames, c.startPos),
    apexSpeed: speedAt(frames, c.apexPos),
    minSpeed: Math.min(...speeds),
    exitSpeed: speedAt(frames, c.endPos),
    maxBrake,
    braked,
    brakePos: firstBrake ? firstBrake.pos : null,
    fullThrottlePos: backToThrottle ? backToThrottle.pos : null,
    peakSteerDeg: Math.max(...frames.map((f) => Math.abs(f.str))),
    apexGear: frames[apexIdx]!.gear,
  };
}
