/**
 * Extras, stint-wide diagnostics beyond the four required items.
 *
 *  - Vmax cap: the straight-line speed pins at one identical value across every lap, which is a
 *    limiter/top-speed cap, not corrupt data.
 *  - Tyre story: which corner of the car is working hardest (hottest), read off the decoded
 *    temperatures (the fixed-point field from item 0).
 */

import type { Lap } from "../laps/segment.ts";
import type { DecodedFrame } from "../types.ts";
import { mean } from "../util/stats.ts";

export interface VmaxDiagnostic {
  vmaxKmh: number;
  pinnedSharePct: number; // share of racing frames within 0.5 km/h of vmax
  perLapMax: number[]; // each racing lap's own top speed
}

export interface TyreDiagnostic {
  meanC: { fl: number; fr: number; rl: number; rr: number };
  maxC: { fl: number; fr: number; rl: number; rr: number };
  hottest: "fl" | "fr" | "rl" | "rr";
  frontRearSpreadC: number; // mean front - mean rear
  leftRightSpreadC: number; // mean left - mean right
}

function racing(laps: Lap[]): Lap[] {
  return laps.filter((l) => l.isRacing);
}

export function vmaxDiagnostic(laps: Lap[]): VmaxDiagnostic | null {
  const rl = racing(laps);
  const frames = rl.flatMap((l) => l.frames);
  if (frames.length === 0) return null;
  const speeds = frames.map((f) => f.spd);
  const vmax = Math.max(...speeds);
  const pinned = speeds.filter((s) => s >= vmax - 0.5).length;
  const pinnedSharePct = (100 * pinned) / speeds.length;
  const perLapMax = rl.map((l) => Math.max(...l.frames.map((f) => f.spd)));
  return { vmaxKmh: vmax, pinnedSharePct, perLapMax };
}

export function tyreDiagnostic(laps: Lap[]): TyreDiagnostic | null {
  const frames: DecodedFrame[] = racing(laps).flatMap((l) => l.frames);
  if (frames.length === 0) return null;
  const corners = ["fl", "fr", "rl", "rr"] as const;
  const meanC = { fl: 0, fr: 0, rl: 0, rr: 0 };
  const maxC = { fl: -Infinity, fr: -Infinity, rl: -Infinity, rr: -Infinity };
  for (const c of corners) {
    const vals = frames.map((f) => f.tyres[c]);
    meanC[c] = mean(vals);
    maxC[c] = Math.max(...vals);
  }
  const hottest = corners.reduce(
    (a, c) => (maxC[c] > maxC[a] ? c : a),
    corners[0],
  );
  const frontRearSpreadC =
    (meanC.fl + meanC.fr) / 2 - (meanC.rl + meanC.rr) / 2;
  const leftRightSpreadC =
    (meanC.fl + meanC.rl) / 2 - (meanC.fr + meanC.rr) / 2;
  return { meanC, maxC, hottest, frontRearSpreadC, leftRightSpreadC };
}
