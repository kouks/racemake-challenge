/**
 * Turn the facts into a race engineer's radio call.
 *
 * The words can come from a template or from an LLM, but either way they pass through
 * `validateCall`, which is the real work here: it refuses any call that names a corner other
 * than the one we diagnosed, or cites a number we did not compute. An LLM that "improves" the
 * call by inventing "brake ten metres earlier" (a distance we never measured) or "Turn 5" (not
 * where the time went) is rejected and we fall back to the grounded template. Fabrication
 * can't reach the driver.
 */

import type { RadioFacts } from "./facts.ts";

export interface RadioCall {
  text: string;
  source: "template" | "llm";
  /** If an LLM draft was tried and rejected, why. */
  rejectedDraft?: { text: string; violations: string[] };
}

interface AllowedValue {
  value: number;
  tol: number;
}

/** Every number the call is allowed to state, with a tolerance for rounding/paraphrase. */
function allowedNumbers(f: RadioFacts): AllowedValue[] {
  const secs = (ms: number) => Math.abs(ms) / 1000;
  const vals: AllowedValue[] = [
    { value: f.worstLap, tol: 0.1 },
    { value: f.bestLap, tol: 0.1 },
    { value: f.corner.id, tol: 0.1 },
    { value: secs(f.gapMs), tol: 0.08 },
    { value: secs(f.lossMs), tol: 0.08 },
    { value: Math.abs(f.lossShare) * 100, tol: 6 },
    { value: f.minSpeedWorst, tol: 2 },
    { value: f.minSpeedBest, tol: 2 },
    { value: Math.abs(f.minSpeedDelta), tol: 3 },
    { value: f.entrySpeedWorst, tol: 2 },
    { value: f.entrySpeedBest, tol: 2 },
    { value: Math.abs(f.entrySpeedWorst - f.entrySpeedBest), tol: 3 },
    { value: f.exitSpeedWorst, tol: 2 },
    { value: f.exitSpeedBest, tol: 2 },
    { value: Math.abs(f.exitSpeedWorst - f.exitSpeedBest), tol: 3 },
  ];
  // brake pedal may be spoken as a fraction (0.40) or a percentage (40%)
  for (const b of [f.maxBrakeWorst, f.maxBrakeBest]) {
    vals.push({ value: b, tol: 0.05 }, { value: b * 100, tol: 5 });
  }
  if (f.corner.apexGear !== null)
    vals.push({ value: f.corner.apexGear, tol: 0.1 });
  return vals;
}

/** The smallest speed difference worth a radio call. Below this it's noise. km/h. */
const SPEED_SIG = 4;

/**
 * Pick the dominant, grounded reason the worst lap lost this corner, and advice that matches the
 * *direction* of the numbers. The point is to never lead with a negligible delta, and never give
 * advice the data contradicts (e.g. "carry more entry speed" when the driver already entered hot).
 */
function selectCause(f: RadioFacts): {
  cause: string;
  advice: string;
  weak?: boolean;
} {
  const r = (x: number) => Math.abs(x).toFixed(0);
  const entryDelta = f.entrySpeedWorst - f.entrySpeedBest; // + = worst entered faster
  const exitDelta = f.exitSpeedWorst - f.exitSpeedBest; // − = worst exited slower
  const minDelta = f.minSpeedDelta; // − = worst slower at apex

  // 1. a flat corner the driver needlessly braked for (loses the whole entry)
  if (f.bestTookFlat && f.maxBrakeWorst >= 0.1 && minDelta <= -SPEED_SIG) {
    return {
      cause:
        `you braked to ${f.maxBrakeWorst.toFixed(2)} and lost the entry, down to ${r(f.minSpeedWorst)} km/h, ` +
        `where your best lap ran it flat at ${r(f.minSpeedBest)}`,
      advice: `it's a flat kink, off the brake, take it flat`,
    };
  }
  // 2. over-drove the entry: faster in but slower out, the classic exit-killer
  if (entryDelta >= SPEED_SIG && exitDelta <= -SPEED_SIG) {
    return {
      cause:
        `you're ${r(entryDelta)} km/h hotter into it, ${r(f.entrySpeedWorst)} vs ${r(f.entrySpeedBest)}, ` +
        `but ${r(exitDelta)} slower onto the exit, ${r(f.exitSpeedWorst)} vs ${r(f.exitSpeedBest)}`,
      advice: `you're over-driving the entry, brake a touch earlier, settle it, and get the power down sooner`,
    };
  }
  // 3. under-drove the entry: slower in
  if (entryDelta <= -SPEED_SIG) {
    return {
      cause: `you're ${r(entryDelta)} km/h down on entry, ${r(f.entrySpeedWorst)} vs ${r(f.entrySpeedBest)} on your best`,
      advice: `brake later and carry more speed in`,
    };
  }
  // 4. just slow through the middle
  if (minDelta <= -SPEED_SIG) {
    return {
      cause: `you're ${r(minDelta)} km/h slower through the corner, ${r(f.minSpeedWorst)} vs ${r(f.minSpeedBest)} at the apex`,
      advice: `carry more mid-corner speed`,
    };
  }
  // 5. nothing decisive, say so rather than invent a story from noise
  return {
    cause: `nothing decisive, you're within a few km/h of your best all through here`,
    advice: `hold the line, the time's elsewhere on the lap`,
    weak: true,
  };
}

/** Reject a call that invents a corner or a number. Returns the specific violations. */
export function validateCall(
  text: string,
  f: RadioFacts,
): { ok: boolean; violations: string[] } {
  const violations: string[] = [];

  // 1. Corner references must all point at the diagnosed corner.
  const turnRefs = [...text.matchAll(/\b(?:turn|corner|t)\s*#?(\d+)\b/gi)].map(
    (m) => Number(m[1]),
  );
  for (const t of turnRefs) {
    if (t !== f.corner.id)
      violations.push(
        `references Turn ${t}, but the loss is at Turn ${f.corner.id}`,
      );
  }

  // 2. Every number must be one we computed (within tolerance).
  const allowed = allowedNumbers(f);
  const nums = [...text.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  for (const n of nums) {
    const ok = allowed.some((a) => Math.abs(n - a.value) <= a.tol);
    if (!ok) violations.push(`cites ${n}, which is not a computed value`);
  }

  return { ok: violations.length === 0, violations };
}

/** Deterministic, grounded call built straight from the facts. Always passes the validator. */
export function renderTemplate(f: RadioFacts): string {
  const lap = `Lap ${f.worstLap}`;
  const turn = `${f.corner.name} (${f.corner.direction})`;
  const lossS = (f.lossMs / 1000).toFixed(1);
  const share = Math.round(f.lossShare * 100);

  const { cause, advice, weak } = selectCause(f);
  const Advice = advice.charAt(0).toUpperCase() + advice.slice(1);
  const conf = f.corner.confidence < 0.5 ? " (low confidence on this one)" : "";
  // For a decisive loss, quantify it; for a non-finding, don't dress up noise as a costly mistake.
  const tail = weak
    ? ""
    : ` That corner cost you ${lossS}s, ${share}% of the lap.`;
  return `${lap}, ${turn}: ${cause}. ${Advice}.${tail}${conf}`;
}

/**
 * Ask an LLM to phrase the call, then validate it. Requires ANTHROPIC_API_KEY. Any rejected
 * draft is returned alongside the fallback so the caller can see what was refused.
 */
async function llmCall(
  f: RadioFacts,
): Promise<{ text: string; violations: string[] } | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const model = process.env.RADIO_LLM_MODEL ?? "claude-haiku-4-5-20251001";

  const system =
    "You are a race engineer giving a driver one short radio call. Rules: use ONLY the numbers " +
    "in the provided facts with their respective unit; never invent a distance, speed, corner number, or time; refer only to " +
    "the corner named in the facts. One sentence, direct, numbers not adjectives." +
    "Avoid stating instructions that are too specific - like which speed to hit (to need) exactly - rather point out the differences";
  const prompt = `Facts (JSON):\n${JSON.stringify(f, null, 2)}\n\nWrite the radio call.`;

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 200,
        system,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    const text = data.content
      ?.map((c) => c.text ?? "")
      .join("")
      .trim();
    if (!text) return null;
    return { text, violations: validateCall(text, f).violations };
  } catch {
    return null; // network/API failure -> silently fall back to the template
  }
}

/** Produce the radio call. Uses the LLM only when opted in AND it passes validation. */
export async function generateRadioCall(
  f: RadioFacts,
  opts: { useLLM?: boolean } = {},
): Promise<RadioCall> {
  const template = renderTemplate(f);
  if (!opts.useLLM) return { text: template, source: "template" };

  const draft = await llmCall(f);
  if (draft && draft.violations.length === 0) {
    return { text: draft.text, source: "llm" };
  }
  return {
    text: template,
    source: "template",
    ...(draft
      ? { rejectedDraft: { text: draft.text, violations: draft.violations } }
      : {}),
  };
}
