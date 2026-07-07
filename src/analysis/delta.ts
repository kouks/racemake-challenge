/**
 * Delta-time trace between two laps.
 *
 * A delta trace answers "where, on the track, did the time actually go?" We express each lap
 * as elapsed-time-versus-position (measured from its own start/finish crossing), sample both
 * on a shared position grid, and subtract. The result is cumulative time lost by `worst`
 * relative to `best` at every point of the lap; its final value equals the lap-time gap.
 *
 * Position, not frame index or wall-clock, is the x-axis, because that is the only axis on
 * which two differently-driven laps line up corner-for-corner.
 */

import type { Lap } from "../laps/segment.ts";
import { interpolate } from "../util/stats.ts";

/** Build elapsed-time-at-position for one lap, measured from its start/finish crossing. */
function elapsedAtPos(lap: Lap): (pos: number) => number {
  const byPos = [...lap.frames].sort((a, b) => a.pos - b.pos);
  const posArr: number[] = [];
  const tsArr: number[] = [];
  for (const f of byPos) {
    if (posArr.length && f.pos === posArr[posArr.length - 1]) continue;
    posArr.push(f.pos);
    tsArr.push(f.ts);
  }
  const t0 = lap.startCrossingMs ?? tsArr[0]!;
  return (pos: number) => interpolate(posArr, tsArr, pos) - t0;
}

export interface DeltaTrace {
  grid: number[]; // positions 0..1
  cumulativeMs: number[]; // (worst - best) elapsed time at each position
  bestLap: number;
  worstLap: number;
  totalMs: number; // final cumulative delta ~ lap-time gap
}

export function deltaTrace(best: Lap, worst: Lap, gridSize = 1000): DeltaTrace {
  const grid = Array.from({ length: gridSize }, (_, i) => i / gridSize);
  const eBest = elapsedAtPos(best);
  const eWorst = elapsedAtPos(worst);
  const cumulativeMs = grid.map((p) => eWorst(p) - eBest(p));
  return {
    grid,
    cumulativeMs,
    bestLap: best.lapNumber,
    worstLap: worst.lapNumber,
    totalMs: cumulativeMs[cumulativeMs.length - 1]!,
  };
}

/** The change in cumulative delta across a position window [startPos, endPos) (circular). */
export function deltaOverWindow(
  trace: DeltaTrace,
  startPos: number,
  endPos: number,
): number {
  const at = (p: number) => interpolate(trace.grid, trace.cumulativeMs, p);
  if (endPos >= startPos) return at(endPos) - at(startPos);
  // window wraps the start/finish line
  const end = trace.cumulativeMs[trace.cumulativeMs.length - 1]!;
  return end - at(startPos) + at(endPos) - trace.cumulativeMs[0]!;
}
