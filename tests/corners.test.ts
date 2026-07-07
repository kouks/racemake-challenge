import { describe, expect, test } from "bun:test";
import { cleanFrames } from "../src/ingest/clean.ts";
import { decodeFrames } from "../src/ingest/decode.ts";
import { type Lap, segmentLaps } from "../src/laps/segment.ts";
import { detectCorners } from "../src/track/corners.ts";
import { buildTrackModel } from "../src/track/model.ts";
import type { StintDocument } from "../src/types.ts";
import { bundledAnalysis } from "./helpers.ts";

/** Detect corners on a stint document after applying an edit to frames in a position window. */
async function cornersWithEdit(
  edit: (f: StintDocument["frames"][number], t: number) => void,
  start: number,
  end: number,
) {
  const doc = JSON.parse(
    await Bun.file("fixtures/hard.telemetry.json").text(),
  ) as StintDocument;
  for (const f of doc.frames) {
    if (f.pos >= start && f.pos <= end)
      edit(f, (f.pos - start) / (end - start));
  }
  const { clean } = cleanFrames(decodeFrames(doc.frames));
  return detectCorners(buildTrackModel(segmentLaps(clean))).corners;
}

/** Re-detect corners from a model built only from the given racing laps. */
function cornersFromLaps(all: Lap[], lapNums: number[]) {
  const laps = all.map((l) => ({
    ...l,
    isRacing: l.isRacing && lapNums.includes(l.lapNumber),
  }));
  return detectCorners(buildTrackModel(laps)).corners;
}

describe("item 2: corner detection", () => {
  test("finds seven corners", async () => {
    const a = await bundledAnalysis();
    expect(a.corners.length).toBe(7);
  });

  test("thresholds are derived from the data, not hard-coded", async () => {
    const a = await bundledAnalysis();
    // enter/exit sit between the straight baseline and the corner peak, by construction
    expect(a.thresholds.enter).toBeGreaterThan(a.thresholds.baseline);
    expect(a.thresholds.enter).toBeLessThan(a.thresholds.peak);
    expect(a.thresholds.exit).toBeLessThan(a.thresholds.enter);
  });

  test("Turn 2 is a fast corner detected from steering, not braking", async () => {
    const a = await bundledAnalysis();
    const t2 = a.corners[1]!;
    // it lives around pos 0.2 and is taken fast (~210 km/h), a lift/flat kink, no heavy brake
    expect(t2.apexPos).toBeGreaterThan(0.18);
    expect(t2.apexPos).toBeLessThan(0.23);
    expect(t2.modelMinSpeed).toBeGreaterThan(180);
  });

  test("THE anti-circularity property: the same corner however it is driven", async () => {
    const a = await bundledAnalysis();
    // lap 3 brakes hard for T2; laps 1,2,4 take it near-flat. The corner must come out the
    // same from either set, geometry, not the driver's brake, defines it.
    const flat = cornersFromLaps(a.laps, [1, 2, 4]);
    const braked = cornersFromLaps(a.laps, [3]);
    expect(flat.length).toBe(braked.length);
    for (let i = 0; i < flat.length; i++) {
      expect(Math.abs(flat[i]!.apexPos - braked[i]!.apexPos)).toBeLessThan(
        0.01,
      );
    }
  });

  test("a chicane is detected as TWO opposite-direction corners", async () => {
    // a left-right flick on the straight between T4 and T5, taken flat (no speed drop), it is
    // still two corners, and the detector must not need a brake/slowdown to see them
    const corners = await cornersWithEdit(
      (f, t) => {
        f.str = 45 * Math.sin(t * Math.PI * 2);
      },
      0.5,
      0.56,
    );
    const inZone = corners.filter((c) => c.apexPos > 0.49 && c.apexPos < 0.57);
    expect(inZone.length).toBe(2);
    // a left then a right (opposite directions)
    expect(new Set(inZone.map((c) => c.direction)).size).toBe(2);
  });

  test("apex is the geometric point (max curvature), not the min-speed point", async () => {
    const a = await bundledAnalysis();
    // For T2 the min-speed point on the braked lap sits well away from the flat-lap min-speed
    // point, but the apex (from steering) is stable, proof it is not min-speed-defined.
    const t2 = a.corners[1]!;
    const grid = a.model.grid;
    let maxSteerIdx = 0;
    for (let j = 0; j < grid.length; j++) {
      if (
        grid[j]! >= t2.startPos &&
        grid[j]! <= t2.endPos &&
        a.model.absSteer[j]! > a.model.absSteer[maxSteerIdx]!
      ) {
        maxSteerIdx = j;
      }
    }
    expect(Math.abs(grid[maxSteerIdx]! - t2.apexPos)).toBeLessThan(0.005);
  });
});
