import { describe, expect, test } from "bun:test";
import { cleanFrames } from "../src/ingest/clean.ts";
import { decodeFrames } from "../src/ingest/decode.ts";
import { racingLaps, segmentLaps } from "../src/laps/segment.ts";
import { detectCorners } from "../src/track/corners.ts";
import { reconstructTrack } from "../src/track/geometry.ts";
import { buildTrackModel } from "../src/track/model.ts";
import type { StintDocument } from "../src/types.ts";

async function reconstructOf(path: string) {
  const doc = JSON.parse(await Bun.file(path).text()) as StintDocument;
  const { clean } = cleanFrames(decodeFrames(doc.frames));
  const laps = segmentLaps(clean);
  const { corners } = detectCorners(buildTrackModel(laps));
  const best = racingLaps(laps).reduce((a, b) =>
    b.lapTimeMs! < a.lapTimeMs! ? b : a,
  );
  return { geo: reconstructTrack(best, corners), corners };
}

async function geometryOf(path: string) {
  return (await reconstructOf(path)).geo;
}

describe("track reconstruction: winding detection", () => {
  test("an ordinary circuit reconstructs as a single loop (winding ±1)", async () => {
    const g = await geometryOf("fixtures/hard.telemetry.json");
    expect(Math.abs(g.winding)).toBe(1);
    expect(Math.abs(g.totalHeadingDeg)).toBeCloseTo(360, 0);
    expect(g.netTurnRatio).toBeGreaterThan(0.15); // predominantly one-directional
  });

  test("a balanced, self-crossing track reconstructs as a figure-8 (winding 0)", async () => {
    // the basic fixture turns as much left as right, so it nets ~zero and must NOT be forced
    // into one revolution, otherwise it spirals.
    const g = await geometryOf("fixtures/basic.telemetry.json");
    expect(g.winding).toBe(0);
    expect(Math.abs(g.totalHeadingDeg)).toBeLessThan(90); // nets ~0, not 360
    expect(g.netTurnRatio).toBeLessThan(0.15);
  });
});

describe("track reconstruction: drawn turn direction matches the corner label", () => {
  // The reconstructed path's chirality at each apex must agree with the corner's L/R label —
  // otherwise the SVG draws right-handers as left-handers (a sign error in the heading integral).
  for (const path of [
    "fixtures/hard.telemetry.json",
    "fixtures/basic.telemetry.json",
  ]) {
    test(path, async () => {
      const { geo, corners } = await reconstructOf(path);
      const P = geo.points;
      const near = (pos: number) =>
        P.reduce(
          (bi, p, i) =>
            Math.abs(p.pos - pos) < Math.abs(P[bi]!.pos - pos) ? i : bi,
          0,
        );
      for (const c of corners) {
        const i = near(c.apexPos);
        const lo = Math.max(0, i - 8);
        const hi = Math.min(P.length - 1, i + 8);
        const v1x = P[i]!.x - P[lo]!.x,
          v1y = P[i]!.y - P[lo]!.y;
        const v2x = P[hi]!.x - P[i]!.x,
          v2y = P[hi]!.y - P[i]!.y;
        const cross = v1x * v2y - v1y * v2x; // >0 CCW = left, <0 CW = right (math y-up)
        const drawn = cross > 0 ? "left" : "right";
        expect(drawn).toBe(c.direction);
      }
    });
  }
});
