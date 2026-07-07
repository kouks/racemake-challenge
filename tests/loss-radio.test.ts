import { describe, expect, test } from "bun:test";
import { renderTemplate, validateCall } from "../src/radio/call.ts";
import type { RadioFacts } from "../src/radio/facts.ts";
import { buildRadioFacts } from "../src/radio/facts.ts";
import { bundledAnalysis } from "./helpers.ts";

/** Minimal facts with sane defaults; override the fields a test cares about. */
function mkFacts(over: Partial<RadioFacts>): RadioFacts {
  return {
    worstLap: 1,
    bestLap: 2,
    gapMs: 200,
    corner: {
      id: 1,
      name: "Turn 1",
      direction: "right",
      apexGear: 4,
      confidence: 0.8,
    },
    lossMs: 50,
    lossShare: 0.25,
    minSpeedWorst: 128,
    minSpeedBest: 128,
    minSpeedDelta: 0,
    maxBrakeWorst: 0.8,
    maxBrakeBest: 0.8,
    bestTookFlat: false,
    entrySpeedWorst: 188,
    entrySpeedBest: 188,
    exitSpeedWorst: 210,
    exitSpeedBest: 210,
    observations: [],
    ...over,
  };
}

describe("item 3: loss localisation", () => {
  test("worst lap is 3, best is 2, gap ~0.55s", async () => {
    const a = await bundledAnalysis();
    expect(a.loss!.worstLap).toBe(3);
    expect(a.loss!.bestLap).toBe(2);
    expect(a.loss!.gapMs).toBeGreaterThan(500);
    expect(a.loss!.gapMs).toBeLessThan(600);
  });

  test("most of the loss lands at Turn 2", async () => {
    const a = await bundledAnalysis();
    expect(a.loss!.diagnosis!.cornerName).toBe("Turn 2");
    expect(a.loss!.primaryShare).toBeGreaterThan(0.75);
  });

  test("diagnosis is grounded in a real input difference (brake where best was flat)", async () => {
    const a = await bundledAnalysis();
    const joined = a.loss!.diagnosis!.observations.join(" ");
    expect(joined).toContain("flat");
  });
});

describe("item 4: radio call guardrail", () => {
  test("every number in the template traces to a computed value", async () => {
    const a = await bundledAnalysis();
    const facts = buildRadioFacts(a.loss!, a.corners)!;
    const call = renderTemplate(facts);
    expect(validateCall(call, facts).ok).toBe(true);
  });

  test("rejects a call that names the wrong corner", async () => {
    const a = await bundledAnalysis();
    const facts = buildRadioFacts(a.loss!, a.corners)!;
    const v = validateCall("Turn 5: brake earlier.", facts);
    expect(v.ok).toBe(false);
    expect(v.violations.join(" ")).toContain("Turn 5");
  });

  test("rejects a call that invents a number", async () => {
    const a = await bundledAnalysis();
    const facts = buildRadioFacts(a.loss!, a.corners)!;
    const v = validateCall("Turn 2: you hit 250 km/h mid-corner.", facts);
    expect(v.ok).toBe(false);
    expect(v.violations.join(" ")).toContain("250");
  });
});

describe("item 4: radio call leads with the dominant, correctly-directed factor", () => {
  test("over-driven entry (hot in, slow out) is not read as an apex problem", () => {
    // worst entered 13 faster, exited 8 slower, apex within 1 km/h, the loss is the exit
    const f = mkFacts({
      entrySpeedWorst: 201,
      entrySpeedBest: 188,
      exitSpeedWorst: 208,
      exitSpeedBest: 216,
      minSpeedWorst: 127,
      minSpeedBest: 128,
      minSpeedDelta: -1,
    });
    const call = renderTemplate(f);
    expect(call).toContain("hotter into it");
    expect(call).toContain("slower onto the exit");
    // must NOT tell a driver who entered too hot to carry more entry speed
    expect(call.toLowerCase()).not.toContain("carry more speed in");
    expect(validateCall(call, f).ok).toBe(true);
  });

  test("a genuinely slow entry is coached to carry more in", () => {
    const f = mkFacts({
      entrySpeedWorst: 175,
      entrySpeedBest: 190,
      exitSpeedWorst: 205,
      exitSpeedBest: 206,
    });
    const call = renderTemplate(f);
    expect(call).toContain("down on entry");
    expect(validateCall(call, f).ok).toBe(true);
  });

  test("when nothing is significant it says so instead of inventing a story", () => {
    const f = mkFacts({}); // all deltas ~0
    const call = renderTemplate(f);
    expect(call.toLowerCase()).toContain("nothing decisive");
    expect(validateCall(call, f).ok).toBe(true);
  });
});
