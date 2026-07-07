import { describe, expect, test } from "bun:test";
import { frameRejectReasons } from "../src/ingest/clean.ts";
import type { DecodedFrame } from "../src/types.ts";
import { bundledAnalysis } from "./helpers.ts";

const okFrame: DecodedFrame = {
  ts: 1000,
  lap: 2,
  pos: 0.5,
  spd: 200,
  thr: 1,
  brk: 0,
  str: 5,
  gear: 5,
  rpm: 8000,
  tyres: { fl: 90, fr: 88, rl: 85, rr: 84 },
};

describe("item 1: frame validity", () => {
  test("accepts a normal frame", () => {
    expect(frameRejectReasons(okFrame)).toEqual([]);
  });
  test("rejects the corrupt spike (4021 km/h, 64510 rpm)", () => {
    const bad = { ...okFrame, spd: 4021.4, rpm: 64510 };
    expect(frameRejectReasons(bad).length).toBeGreaterThan(0);
  });
});

describe("item 1: lap classification on the real stint", () => {
  test("exactly one corrupt frame is dropped", async () => {
    const a = await bundledAnalysis();
    expect(a.rejected.length).toBe(1);
    expect(a.rejected[0]!.frame.spd).toBeCloseTo(4021.4, 1);
  });

  test("exactly four racing laps, with the expected times", async () => {
    const a = await bundledAnalysis();
    const racing = a.racing.map((l) => l.lapNumber);
    expect(racing).toEqual([1, 2, 3, 4]);
    const times = a.racing.map((l) => +(l.lapTimeMs! / 1000).toFixed(3));
    expect(times).toEqual([73.789, 73.518, 74.069, 73.59]);
  });

  test("out-lap and in-lap are excluded", async () => {
    const a = await bundledAnalysis();
    const byNum = new Map(a.laps.map((l) => [l.lapNumber, l]));
    expect(byNum.get(0)!.kind).toBe("out-lap");
    expect(byNum.get(0)!.isRacing).toBe(false);
    expect(byNum.get(5)!.kind).toBe("in-lap");
    expect(byNum.get(5)!.isRacing).toBe(false);
  });

  test("lap time is measured at the crossing, not first/last frame", async () => {
    const a = await bundledAnalysis();
    const lap2 = a.laps.find((l) => l.lapNumber === 2)!;
    // crossing-based time differs from a naive first->last-frame span
    const naive = lap2.frames[lap2.frames.length - 1]!.ts - lap2.frames[0]!.ts;
    expect(Math.abs(lap2.lapTimeMs! - naive)).toBeGreaterThan(0);
  });
});
