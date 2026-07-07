/**
 * Boundary validation for uploaded stint documents.
 *
 * Cleaning (clean.ts) rejects impossible *values*; this rejects malformed *structure* before the
 * pipeline runs, so a frame missing `str` produces a clear 400 rather than silent NaN downstream.
 */

import type { StintDocument } from "../types.ts";

const FRAME_NUMBER_KEYS = [
  "ts",
  "lap",
  "pos",
  "spd",
  "thr",
  "brk",
  "str",
  "gear",
  "rpm",
] as const;
const TYRE_KEYS = ["fl", "fr", "rl", "rr"] as const;

export type ParseResult =
  | { ok: true; doc: StintDocument }
  | { ok: false; error: string };

function isFiniteNumber(v: unknown): boolean {
  return typeof v === "number" && Number.isFinite(v);
}

/** Validate an untrusted body and narrow it to a StintDocument, or explain why it isn't one. */
export function parseStintDocument(body: unknown): ParseResult {
  if (typeof body !== "object" || body === null)
    return { ok: false, error: "body must be a JSON object" };
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.frames))
    return { ok: false, error: "expected a `frames` array" };
  if (b.frames.length === 0) return { ok: false, error: "`frames` is empty" };

  for (let i = 0; i < b.frames.length; i++) {
    const f = b.frames[i];
    if (typeof f !== "object" || f === null)
      return { ok: false, error: `frame ${i} is not an object` };
    const fr = f as Record<string, unknown>;
    for (const k of FRAME_NUMBER_KEYS) {
      if (!isFiniteNumber(fr[k]))
        return {
          ok: false,
          error: `frame ${i}: \`${k}\` must be a finite number`,
        };
    }
    const t = fr.tyres;
    if (typeof t !== "object" || t === null)
      return { ok: false, error: `frame ${i}: missing \`tyres\`` };
    const ty = t as Record<string, unknown>;
    for (const k of TYRE_KEYS) {
      if (!isFiniteNumber(ty[k]))
        return {
          ok: false,
          error: `frame ${i}: \`tyres.${k}\` must be a finite number`,
        };
    }
  }
  return { ok: true, doc: body as StintDocument };
}
