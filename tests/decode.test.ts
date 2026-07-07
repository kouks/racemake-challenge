import { describe, expect, test } from "bun:test";
import { decodeFrame, decodeTyres, TEMPERATURE_SCALE } from "../src/ingest/decode.ts";
import type { WireFrame } from "../src/types.ts";

describe("item 0: fixed-point tyre decode", () => {
  test("raw 579 decodes to 57.9 C", () => {
    expect(decodeTyres({ fl: 579, fr: 551, rl: 574, rr: 541 })).toEqual({
      fl: 57.9,
      fr: 55.1,
      rl: 57.4,
      rr: 54.1,
    });
  });

  test("scale matches recorder.rs", () => {
    expect(TEMPERATURE_SCALE).toBe(10);
  });

  test("non-tyre channels pass through unchanged", () => {
    const wire: WireFrame = {
      ts: 48,
      lap: 0,
      pos: 0.4,
      spd: 55.2,
      thr: 1,
      brk: 0,
      str: 0.2,
      gear: 2,
      rpm: 8716,
      tyres: { fl: 579, fr: 551, rl: 574, rr: 541 },
    };
    const d = decodeFrame(wire);
    expect(d.spd).toBe(55.2);
    expect(d.rpm).toBe(8716);
    expect(d.tyres.fl).toBe(57.9);
  });
});
