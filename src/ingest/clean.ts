/**
 * Frame-level cleaning.
 *
 * The stream is untrusted. Before any aggregation we drop frames that are physically
 * impossible, because a single corrupt frame poisons medians, maxima and the track model.
 * This stint contains exactly one: lap 2, pos 0.97, spd 4021 km/h, rpm 64510, a wire
 * glitch, not a data point.
 *
 * We gate on physical ceilings rather than magic percentiles: a GT/prototype does not
 * exceed ~360 km/h or ~12000 rpm, and pedals live in [0, 1]. These ceilings sit far above
 * everything legitimate in the stint (max real speed 256 km/h, max real rpm ~8800), so
 * they only ever fire on genuine corruption. We also require finite numbers and a sane
 * gear. Every rejection is recorded, nothing is dropped silently.
 */

import type { DecodedFrame } from "../types.ts";

/** Physical ceilings. Chosen to sit well clear of anything a real lap produces. */
export const LIMITS = {
  spdMax: 360, // km/h, above any GT/prototype top speed
  rpmMax: 12000, // engine redline has comfortable margin here
  gearMin: -1,
  gearMax: 8,
} as const;

export interface FrameRejection {
  index: number;
  frame: DecodedFrame;
  reasons: string[];
}

export interface CleanResult {
  clean: DecodedFrame[];
  rejected: FrameRejection[];
}

/** List the reasons a frame is physically impossible (empty = the frame is valid). */
export function frameRejectReasons(f: DecodedFrame): string[] {
  const reasons: string[] = [];
  const finite = (x: number) => Number.isFinite(x);

  if (![f.ts, f.pos, f.spd, f.thr, f.brk, f.str, f.rpm, f.gear].every(finite)) {
    reasons.push("non-finite channel");
  }
  if (f.pos < 0 || f.pos > 1) reasons.push(`pos out of [0,1]: ${f.pos}`);
  if (f.spd < 0 || f.spd > LIMITS.spdMax)
    reasons.push(`spd out of range: ${f.spd}`);
  if (f.rpm < 0 || f.rpm > LIMITS.rpmMax)
    reasons.push(`rpm out of range: ${f.rpm}`);
  if (f.thr < 0 || f.thr > 1) reasons.push(`thr out of [0,1]: ${f.thr}`);
  if (f.brk < 0 || f.brk > 1) reasons.push(`brk out of [0,1]: ${f.brk}`);
  if (f.gear < LIMITS.gearMin || f.gear > LIMITS.gearMax) {
    reasons.push(`gear out of range: ${f.gear}`);
  }
  return reasons;
}

/** Split decoded frames into the clean stream and a logged list of rejects. */
export function cleanFrames(frames: DecodedFrame[]): CleanResult {
  const clean: DecodedFrame[] = [];
  const rejected: FrameRejection[] = [];
  frames.forEach((frame, index) => {
    const reasons = frameRejectReasons(frame);
    if (reasons.length === 0) clean.push(frame);
    else rejected.push({ index, frame, reasons });
  });
  return { clean, rejected };
}
