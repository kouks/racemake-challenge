import { describe, expect, test } from "bun:test";
import { app } from "../src/index.ts";

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

describe("API, success paths", () => {
  test("GET / lists the routes", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.service).toContain("racemake");
    expect(Array.isArray(body.routes)).toBe(true);
  });

  test("GET /examples/hard returns the full report", async () => {
    const res = await app.request("/examples/hard");
    expect(res.status).toBe(200);
    const r = (await res.json()) as any;
    for (const key of [
      "meta",
      "cleaning",
      "laps",
      "corners",
      "cornerThresholds",
      "loss",
      "diagnostics",
      "radioCall",
    ]) {
      expect(r).toHaveProperty(key);
    }
    expect(r.corners).toHaveLength(7);
    expect(
      r.laps.filter((l: { kind: string }) => l.kind === "racing"),
    ).toHaveLength(4);
    expect(r.cleaning.rejectionReasons).toHaveLength(1); // the one corrupt frame
    expect(r.loss.diagnosis.cornerName).toBe("Turn 2");
    expect(r.loss.primaryShare).toBeGreaterThan(0.75);
    expect(typeof r.radioCall).toBe("string");
    expect(r.radioCall).toContain("Turn 2");
  });

  test("GET /examples/basic returns a 5-corner figure-8 report", async () => {
    const res = await app.request("/examples/basic");
    expect(res.status).toBe(200);
    const r = (await res.json()) as any;
    expect(r.corners).toHaveLength(5);
    expect(
      r.laps.filter((l: { kind: string }) => l.kind === "racing"),
    ).toHaveLength(2);
  });

  test("GET /examples/:name/track returns an SVG", async () => {
    const res = await app.request("/examples/hard/track");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect((await res.text()).trimStart()).toStartWith("<svg");
  });

  test("?llm=1 without a key falls back to the deterministic call", async () => {
    const res = await app.request("/examples/hard?llm=1");
    expect(res.status).toBe(200);
    const r = (await res.json()) as any;
    expect(r.radioCall).toContain("Turn 2"); // the template call, not an LLM one
  });

  test("POST /analyze with a stint document returns a report", async () => {
    const res = await app.request(
      "/analyze",
      json(await Bun.file("fixtures/basic.telemetry.json").text()),
    );
    expect(res.status).toBe(200);
    const r = (await res.json()) as any;
    expect(r.corners).toHaveLength(5);
    expect(r.meta.frameCount).toBeGreaterThan(0);
  });

  test("POST /track with a stint document returns an SVG", async () => {
    const res = await app.request(
      "/track",
      json(await Bun.file("fixtures/hard.telemetry.json").text()),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect((await res.text()).trimStart()).toStartWith("<svg");
  });

  test("GET /examples/:name/delta returns a downsampled delta trace", async () => {
    const res = await app.request("/examples/hard/delta");
    expect(res.status).toBe(200);
    const d = (await res.json()) as any;
    expect(d.bestLap).toBe(2);
    expect(d.worstLap).toBe(3);
    expect(d.samples.length).toBeGreaterThan(50);
    expect(d.samples[0]).toHaveProperty("pos");
    expect(d.samples[0]).toHaveProperty("deltaMs");
  });

  test("POST /delta with a stint document returns a trace", async () => {
    const res = await app.request(
      "/delta",
      json(await Bun.file("fixtures/hard.telemetry.json").text()),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).totalMs).toBeGreaterThan(400);
  });
});

describe("API, expected failures", () => {
  test("unknown example → 404", async () => {
    const res = await app.request("/examples/nope");
    expect(res.status).toBe(404);
    expect(((await res.json()) as any).error).toBeDefined();
  });

  test("unknown example track → 404", async () => {
    expect((await app.request("/examples/nope/track")).status).toBe(404);
  });

  test("a removed /stint route → 404", async () => {
    expect((await app.request("/stint")).status).toBe(404);
  });

  test("POST /analyze with a non-JSON body → 400", async () => {
    const res = await app.request("/analyze", json("this is not json"));
    expect(res.status).toBe(400);
  });

  test("POST /analyze with JSON lacking a frames array → 400", async () => {
    const res = await app.request("/analyze", json({ nope: 1 }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain("frames");
  });

  test("POST /track with an invalid body → 400", async () => {
    expect((await app.request("/track", json({}))).status).toBe(400);
  });

  test("POST /analyze with a frame missing a field → 400 naming the field", async () => {
    const body = {
      frames: [
        {
          ts: 1,
          lap: 0,
          pos: 0.5,
          spd: 100,
          thr: 1,
          brk: 0,
          gear: 3,
          rpm: 8000,
          tyres: { fl: 500, fr: 500, rl: 500, rr: 500 },
        },
      ],
    };
    const res = await app.request("/analyze", json(body)); // no `str`
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain("str");
  });

  test("GET /examples/:name/delta with an unknown example → 404", async () => {
    expect((await app.request("/examples/nope/delta")).status).toBe(404);
  });

  test("POST /track with a stint that has no racing lap → 422", async () => {
    // two frames on a single partial lap: never crosses start/finish, so nothing to reconstruct
    const frame = (ts: number, pos: number) => ({
      ts,
      lap: 0,
      pos,
      spd: 50,
      thr: 1,
      brk: 0,
      str: 0,
      gear: 2,
      rpm: 8000,
      tyres: { fl: 500, fr: 500, rl: 500, rr: 500 },
    });
    const doc = {
      schema: "x",
      recorder: { name: "x", version: "0" },
      session_id: "x",
      note: "",
      frame_count: 2,
      frames: [frame(0, 0.4), frame(100, 0.45)],
    };
    const res = await app.request("/track", json(doc));
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error).toContain("reconstruct");
  });
});
