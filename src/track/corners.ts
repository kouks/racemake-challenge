/**
 * Cut the track into corners, each split entry / apex / exit.
 *
 * Detection runs on the median |steering| profile from the track model, so a corner is
 * defined by the track's geometry, not by any single lap's brake or speed. That is what
 * makes the same corner come out the same whether it was braked hard or taken flat.
 *
 * Thresholds are scale-free. We never hard-code "a corner is >15° of steering", that number
 * is specific to one car's steering ratio and one track. Instead we locate two levels from
 * the profile itself:
 *   - a straight-line baseline (the calmest part of the lap), and
 *   - a characteristic corner peak (a high quantile of the profile),
 * and a corner is where steering climbs a fraction of the way from baseline to peak. Any
 * track, any steering ratio, the fractions hold.
 *
 * Hysteresis (a higher enter level than exit level) keeps a single corner from fragmenting
 * into several when steering wobbles around the threshold, and the detector treats the lap
 * as circular so a corner straddling the start/finish line is still found as one corner.
 *
 * Apex is the point of maximum curvature (maximum |steering|), a geometric property of the
 * track. It is explicitly NOT the minimum-speed point, which is where *this driver* chose to
 * be slowest and would grade the driver against himself.
 */

import { mean, quantile } from "../util/stats.ts";
import type { TrackModel } from "./model.ts";

export const CORNER_PARAMS = {
  /** Baseline = median of the calmest `baselineFraction` of the lap (straight-line steering). */
  baselineFraction: 0.4,
  /** Characteristic corner peak = this quantile of the |steering| profile. */
  peakQuantile: 0.95,
  /** Enter a corner when |steering| rises this fraction from baseline toward peak. */
  enterFraction: 0.25,
  /** Stay in the corner until |steering| falls back below this fraction (hysteresis). */
  exitFraction: 0.12,
  /** Drop anything shorter than this share of the lap, noise, not a corner. */
  minCornerFraction: 0.01,
  /**
   * Merge two same-direction corners separated by less than this share of the lap, one corner
   * that a brief steering wobble split in two. Opposite-direction neighbours are never merged:
   * that is a chicane, and its left and right are two distinct corners.
   */
  mergeGapFraction: 0.01,
} as const;

export interface Corner {
  id: number;
  name: string; // "Turn 3"
  direction: "left" | "right";
  startPos: number; // turn-in
  apexPos: number; // maximum curvature (entry = startPos→apexPos, exit = apexPos→endPos)
  endPos: number; // corner exit complete
  apexSteerDeg: number; // |steering| at apex (curvature magnitude)
  modelMinSpeed: number; // track-typical speed at the apex (reference, not a definition)
  /** 0..1, how confident we are this is a real, well-sampled corner. */
  confidence: number;
}

export interface CornerDetection {
  corners: Corner[];
  thresholds: { baseline: number; peak: number; enter: number; exit: number };
}

/** Circular distance from a to b going forward (a -> b) on a unit loop. */
function forwardSpan(a: number, b: number): number {
  const d = b - a;
  return d >= 0 ? d : d + 1;
}

export function detectCorners(model: TrackModel): CornerDetection {
  const { absSteer, steer, speed, grid, coverage } = model;
  const n = grid.length;

  // --- derive the two levels and the enter/exit thresholds from the profile itself ---
  const finite = absSteer.filter((x) => Number.isFinite(x));
  const sortedLow = [...finite].sort((a, b) => a - b);
  const straight = sortedLow.slice(
    0,
    Math.max(1, Math.floor(CORNER_PARAMS.baselineFraction * sortedLow.length)),
  );
  const baseline = mean(straight);
  const peak = quantile(finite, CORNER_PARAMS.peakQuantile);
  const range = Math.max(peak - baseline, 1e-6);
  const enter = baseline + CORNER_PARAMS.enterFraction * range;
  const exit = baseline + CORNER_PARAMS.exitFraction * range;

  // --- rotate so the walk starts on a straight, so a start/finish corner isn't split ---
  let startIdx = absSteer.findIndex((x) => Number.isFinite(x) && x < exit);
  if (startIdx < 0) startIdx = 0; // whole lap is a corner (degenerate), bail to linear
  const at = (k: number) => (startIdx + k) % n;

  // --- hysteresis walk collecting [enter, exit] index ranges ---
  const ranges: Array<{ i0: number; i1: number }> = [];
  let inside = false;
  let i0 = 0;
  for (let k = 0; k < n; k++) {
    const v = absSteer[at(k)]!;
    if (!Number.isFinite(v)) continue;
    if (!inside && v > enter) {
      inside = true;
      i0 = k;
    } else if (inside && v < exit) {
      ranges.push({ i0, i1: k - 1 });
      inside = false;
    }
  }
  if (inside) ranges.push({ i0, i1: n - 1 });

  // --- map back to positions, merge near-touching corners, drop slivers ---
  type Seg = { startPos: number; endPos: number; idx: number[] };
  let segs: Seg[] = ranges.map((r) => {
    const idx: number[] = [];
    for (let k = r.i0; k <= r.i1; k++) idx.push(at(k));
    return {
      startPos: grid[idx[0]!]!,
      endPos: grid[idx[idx.length - 1]!]!,
      idx,
    };
  });

  segs = segs
    .filter(
      (s) =>
        forwardSpan(s.startPos, s.endPos) >= CORNER_PARAMS.minCornerFraction,
    )
    .sort((a, b) => a.startPos - b.startPos);

  // A region's turn direction. Each hysteresis region is single-signed already: for steering to
  // reverse it must pass through zero, which drops |steering| below the exit threshold and ends
  // the region, so the sign here is unambiguous.
  const dirOf = (idx: number[]): number => {
    let net = 0;
    for (const j of idx) net += steer[j]!;
    return net >= 0 ? 1 : -1;
  };

  // Merge only same-direction neighbours (a single corner a wobble split in two). Opposite
  // directions are left apart: that is a chicane, and its two halves are two corners.
  const merged: Seg[] = [];
  for (const s of segs) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      forwardSpan(prev.endPos, s.startPos) < CORNER_PARAMS.mergeGapFraction &&
      dirOf(prev.idx) === dirOf(s.idx)
    ) {
      prev.endPos = s.endPos;
      prev.idx = prev.idx.concat(s.idx);
    } else {
      merged.push({ ...s });
    }
  }

  const corners: Corner[] = merged.map((s, i) => {
    const idx = s.idx;
    // apex = maximum curvature within the corner
    let apexIdx = idx[0]!;
    for (const j of idx) if (absSteer[j]! > absSteer[apexIdx]!) apexIdx = j;
    const apexPos = grid[apexIdx]!;
    const apexSteer = absSteer[apexIdx]!;

    const minCov = Math.min(...idx.map((j) => coverage[j]!));
    const sharpness = Math.min(1, (apexSteer - enter) / range);
    const confidence = Math.max(
      0,
      Math.min(1, (minCov / model.lapCount) * (0.5 + 0.5 * sharpness)),
    );

    return {
      id: i + 1,
      name: `Turn ${i + 1}`,
      direction: steer[apexIdx]! >= 0 ? "right" : "left",
      startPos: grid[idx[0]!]!,
      apexPos,
      endPos: grid[idx[idx.length - 1]!]!,
      apexSteerDeg: apexSteer,
      modelMinSpeed: Math.min(...idx.map((j) => speed[j]!)),
      confidence,
    };
  });

  return { corners, thresholds: { baseline, peak, enter, exit } };
}

/** Which corner (if any) a lap position falls in. Circular-aware. */
export function cornerAtPos(corners: Corner[], pos: number): Corner | null {
  for (const c of corners) {
    const span = forwardSpan(c.startPos, c.endPos);
    if (forwardSpan(c.startPos, pos) <= span) return c;
  }
  return null;
}
