/**
 * HTTP surface (Hono). Turns a raw telemetry stint into a race engineer's read on it.
 *
 * Two bundled example stints (`basic`, `hard`) are analysed once and cached; the POST routes
 * accept any stint document with the same schema. `?llm=1` on the report routes opts into the
 * guarded LLM radio call, falling back to the deterministic one.
 */

import { type Context, Hono } from "hono";
import {
  type Analysis,
  analyzeStint,
  buildReport,
  deltaSummary,
} from "./analyze.ts";
import { parseStintDocument } from "./ingest/validate.ts";
import { generateRadioCall, renderTemplate } from "./radio/call.ts";
import { renderTrackSvg } from "./track/geometry.ts";
import type { StintDocument } from "./types.ts";

const EXAMPLES = {
  basic: "fixtures/basic.telemetry.json",
  hard: "fixtures/hard.telemetry.json",
} as const;
type ExampleName = keyof typeof EXAMPLES;

/** Full report + a radio call (deterministic, or the guarded LLM draft when `useLLM`). */
async function fullReport(a: Analysis, useLLM: boolean) {
  let radioCall: string | null = null;
  if (a.facts) {
    radioCall = useLLM
      ? (await generateRadioCall(a.facts, { useLLM: true })).text
      : renderTemplate(a.facts);
  }
  return { ...buildReport(a), radioCall };
}

const cache = new Map<ExampleName, Analysis>();
async function example(name: ExampleName): Promise<Analysis> {
  let a = cache.get(name);
  if (!a) {
    const doc = JSON.parse(
      await Bun.file(EXAMPLES[name]).text(),
    ) as StintDocument;
    a = analyzeStint(doc);
    cache.set(name, a);
  }
  return a;
}

/** Narrow a route :name param to a known example, or null. */
function exampleName(name: string): ExampleName | null {
  return name === "basic" || name === "hard" ? name : null;
}

/** Parse a POST body into a stint document, or a 400 response explaining why it isn't one. */
async function bodyDoc(c: Context) {
  const parsed = parseStintDocument(await c.req.json().catch(() => null));
  return parsed.ok
    ? { doc: parsed.doc }
    : { res: c.json({ error: parsed.error }, 400) };
}

const app = new Hono();

app.get("/", (c) =>
  c.json({
    service: "racemake stint analysis",
    routes: [
      "GET  /examples/:name         , full report (:name = basic | hard)",
      "GET  /examples/:name/track   , reconstructed track map (SVG)",
      "GET  /examples/:name/delta   , delta-time trace, worst vs best lap",
      "POST /analyze                , full report for an uploaded stint document",
      "POST /track                  , track map (SVG) for an uploaded stint document",
      "POST /delta                  , delta-time trace for an uploaded stint document",
      "  ?llm=1 on the report routes uses the guarded LLM radio call (falls back to template)",
    ],
  }),
);

app.get("/examples/:name", async (c) => {
  const name = exampleName(c.req.param("name"));
  if (!name) return c.json({ error: "unknown example" }, 404);
  return c.json(
    await fullReport(await example(name), c.req.query("llm") === "1"),
  );
});

app.get("/examples/:name/track", async (c) => {
  const name = exampleName(c.req.param("name"));
  if (!name) return c.json({ error: "unknown example" }, 404);
  const a = await example(name);
  if (!a.geometry)
    return c.json({ error: "no racing lap to reconstruct" }, 422);
  c.header("content-type", "image/svg+xml");
  return c.body(renderTrackSvg(a.geometry, a.corners));
});

app.get("/examples/:name/delta", async (c) => {
  const name = exampleName(c.req.param("name"));
  if (!name) return c.json({ error: "unknown example" }, 404);
  const d = deltaSummary(await example(name));
  if (!d)
    return c.json({ error: "not enough racing laps for a delta trace" }, 422);
  return c.json(d);
});

app.post("/analyze", async (c) => {
  const b = await bodyDoc(c);
  if ("res" in b) return b.res;
  return c.json(
    await fullReport(analyzeStint(b.doc), c.req.query("llm") === "1"),
  );
});

app.post("/track", async (c) => {
  const b = await bodyDoc(c);
  if ("res" in b) return b.res;
  const a = analyzeStint(b.doc);
  if (!a.geometry)
    return c.json({ error: "no racing lap to reconstruct" }, 422);
  c.header("content-type", "image/svg+xml");
  return c.body(renderTrackSvg(a.geometry, a.corners));
});

app.post("/delta", async (c) => {
  const b = await bodyDoc(c);
  if ("res" in b) return b.res;
  const d = deltaSummary(analyzeStint(b.doc));
  if (!d)
    return c.json({ error: "not enough racing laps for a delta trace" }, 422);
  return c.json(d);
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal server error" }, 500);
});

export { app }; // exported for in-process tests (importing does not start a server)

const port = Number(process.env.PORT ?? 3000);
export default { port, fetch: app.fetch };
