/**
 * Build a track model from the racing laps.
 *
 * A corner is a property of the *track*, so we must describe the track without reference to
 * how any single lap drove it. We do that by resampling every racing lap onto one shared
 * position grid and taking the median across laps at each point. The median is deliberate:
 * it means the flat-out lap and the hard-braking lap through the same corner both feed the
 * same grid point, and one driver's mistake can't define the geometry.
 *
 * The signal we trust for shape is |steering|: to follow a corner you must turn the wheel,
 * whether you brake for it or take it flat. Speed and brake are driver choices layered on
 * top of that geometry, useful for diagnosis, wrong for defining where the corner is.
 */

import type { Lap } from "../laps/segment.ts";
import type { DecodedFrame } from "../types.ts";
import { interpolate, median } from "../util/stats.ts";

/** A grid point that a lap only "reaches" by interpolating across a bigger sampling gap than
 * this is treated as uncovered by that lap, so holes don't invent data. ms. */
export const COVERAGE_GAP_MS = 300;

export interface TrackModel {
  grid: number[]; // positions in [0,1), evenly spaced
  absSteer: number[]; // median |steering_deg| across laps, the shape signal
  steer: number[]; // median signed steering, sign gives corner direction (L/R)
  speed: number[]; // median speed (km/h), for cross-checking / diagnosis
  coverage: number[]; // how many laps contributed at each grid point (confidence)
  lapCount: number;
}

interface Resampled {
  values: number[]; // channel value at each grid point
  covered: boolean[]; // false where the point sits inside a sampling hole
}

/** Resample one channel of one lap onto the grid, flagging points that fall inside holes. */
function resampleLap(
  lap: Lap,
  grid: number[],
  channel: (f: DecodedFrame) => number,
): Resampled {
  // Sort by position and drop duplicate positions so interpolation stays monotonic.
  const byPos = [...lap.frames].sort((a, b) => a.pos - b.pos);
  const pos: number[] = [];
  const ts: number[] = [];
  const val: number[] = [];
  for (const f of byPos) {
    if (pos.length && f.pos === pos[pos.length - 1]) continue;
    pos.push(f.pos);
    ts.push(f.ts);
    val.push(channel(f));
  }

  const values = grid.map((g) => interpolate(pos, val, g));
  const covered = grid.map((g) => {
    // Find the bracketing samples; the point is covered if they aren't far apart in time.
    const hi = pos.findIndex((p) => p >= g);
    if (hi <= 0) return g <= pos[0]! ? pos[0] === g : true;
    return ts[hi]! - ts[hi - 1]! <= COVERAGE_GAP_MS;
  });
  return { values, covered };
}

/** Build the track model from the racing laps by median-aggregating across laps. */
export function buildTrackModel(laps: Lap[], gridSize = 1000): TrackModel {
  const grid = Array.from({ length: gridSize }, (_, i) => i / gridSize);
  const racing = laps.filter((l) => l.isRacing);

  const absSteerLaps = racing.map((l) =>
    resampleLap(l, grid, (f) => Math.abs(f.str)),
  );
  const steerLaps = racing.map((l) => resampleLap(l, grid, (f) => f.str));
  const speedLaps = racing.map((l) => resampleLap(l, grid, (f) => f.spd));

  const absSteer: number[] = [];
  const steer: number[] = [];
  const speed: number[] = [];
  const coverage: number[] = [];
  for (let j = 0; j < grid.length; j++) {
    const absVals: number[] = [];
    const steerVals: number[] = [];
    const speedVals: number[] = [];
    for (let l = 0; l < racing.length; l++) {
      if (!absSteerLaps[l]!.covered[j]) continue;
      absVals.push(absSteerLaps[l]!.values[j]!);
      steerVals.push(steerLaps[l]!.values[j]!);
      speedVals.push(speedLaps[l]!.values[j]!);
    }
    absSteer.push(absVals.length ? median(absVals) : NaN);
    steer.push(steerVals.length ? median(steerVals) : NaN);
    speed.push(speedVals.length ? median(speedVals) : NaN);
    coverage.push(absVals.length);
  }

  return { grid, absSteer, steer, speed, coverage, lapCount: racing.length };
}
