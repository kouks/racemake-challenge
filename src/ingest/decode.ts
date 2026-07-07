/**
 * Decode raw wire frames into physical units.
 *
 * The one field that is not what it looks like: tyre temperatures. The recorder writes them as
 * fixed-point integers, `temp_C * 10`, truncated to i16, so a wire value of 579 is 57.9 °C,
 * not 579 °C. We undo that here by dividing by the same scale. The truncation is toward zero, so
 * a decoded value can sit up to 0.1 °C below the true temperature, inside sensor noise, but
 * worth knowing.
 *
 * Every other channel (spd, thr, brk, str, gear, rpm) is already streamed in physical
 * units, so it passes through unchanged.
 */

import type {
  DecodedFrame,
  TyreTempsC,
  WireFrame,
  WireTyres,
} from "../types.ts";

/** Fixed-point scale the recorder applies to tyre temperatures: wire value = °C × 10. */
export const TEMPERATURE_SCALE = 10;

/** Convert one wire tyre block (Celsius * 10) back to Celsius. */
export function decodeTyres(raw: WireTyres): TyreTempsC {
  return {
    fl: raw.fl / TEMPERATURE_SCALE,
    fr: raw.fr / TEMPERATURE_SCALE,
    rl: raw.rl / TEMPERATURE_SCALE,
    rr: raw.rr / TEMPERATURE_SCALE,
  };
}

/** Convert one wire frame into a frame in physical units. */
export function decodeFrame(frame: WireFrame): DecodedFrame {
  return {
    ts: frame.ts,
    lap: frame.lap,
    pos: frame.pos,
    spd: frame.spd,
    thr: frame.thr,
    brk: frame.brk,
    str: frame.str,
    gear: frame.gear,
    rpm: frame.rpm,
    tyres: decodeTyres(frame.tyres),
  };
}

export function decodeFrames(frames: WireFrame[]): DecodedFrame[] {
  return frames.map(decodeFrame);
}
