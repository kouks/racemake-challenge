/**
 * Shared types for the stint analysis pipeline.
 *
 * Two layers matter here:
 *   - `WireFrame` is exactly what the recorder streams. Do not compute on it directly, tyre
 *     temps are fixed-point (°C × 10), not Celsius.
 *   - `DecodedFrame` is the same frame in real physical units. Everything downstream reads
 *     this.
 */

/** One tyre-temperature block as it appears on the wire: Celsius * 10, truncated to i16. */
export interface WireTyres {
  fl: number;
  fr: number;
  rl: number;
  rr: number;
}

/** One frame exactly as serialized by the native recorder. Untrusted. */
export interface WireFrame {
  ts: number; // ms since recording started
  lap: number; // recorder's lap counter
  pos: number; // normalized lap position 0..1
  spd: number; // km/h
  thr: number; // 0..1
  brk: number; // 0..1
  str: number; // steering angle, degrees (negative = left)
  gear: number; // -1 reverse, 0 neutral, 1..8 forward
  rpm: number;
  tyres: WireTyres;
}

/** The top-level stint document the recorder writes. */
export interface StintDocument {
  schema: string;
  recorder: { name: string; version: string };
  session_id: string;
  note: string;
  frame_count: number;
  frames: WireFrame[];
}

/** Tyre core temperatures in degrees Celsius, one probe per corner. */
export interface TyreTempsC {
  fl: number;
  fr: number;
  rl: number;
  rr: number;
}

/** A frame in real physical units, ready to compute on. */
export interface DecodedFrame {
  ts: number; // ms
  lap: number;
  pos: number; // 0..1
  spd: number; // km/h
  thr: number; // 0..1
  brk: number; // 0..1
  str: number; // degrees
  gear: number;
  rpm: number;
  tyres: TyreTempsC; // Celsius
}
