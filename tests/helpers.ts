import { type Analysis, analyzeStint } from "../src/analyze.ts";
import type { StintDocument } from "../src/types.ts";

let cached: Analysis | null = null;

/** Analyse the bundled stint once and share it across tests. */
export async function bundledAnalysis(): Promise<Analysis> {
  if (cached) return cached;
  const doc = JSON.parse(
    await Bun.file("fixtures/hard.telemetry.json").text(),
  ) as StintDocument;
  cached = analyzeStint(doc);
  return cached;
}
