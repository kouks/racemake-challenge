/**
 * Reconstruct the track's shape from the telemetry and draw it.
 *
 * We were given no map, but speed + steering + time is enough to recover the *shape* of the lap.
 * In a bicycle model the path curvature tracks the steering angle, so heading turns at
 * dθ = k · steering · v · dt, and the position integrates as dx,dy = v·dt·(cosθ,sinθ). This is a
 * schematic of the layout, deliberately approximate, not a survey.
 *
 * The one unknown is the gain k (steering→curvature), pinned from the track itself, how differs
 * for an ordinary loop vs a figure-8; see `reconstructTrack`. Corners are drawn at their true
 * angle (a genuine >180° hairpin comes out >180°, no cap); the small residual position drift is
 * then distributed along the path to shut the loop.
 */

import type { Lap } from "../laps/segment.ts";
import { type Corner, cornerAtPos } from "./corners.ts";

export interface TrackPoint {
  x: number;
  y: number;
  pos: number; // lap position 0..1
  spd: number; // km/h, for colouring
}

export interface TrackGeometry {
  points: TrackPoint[]; // closure-corrected: the loop meets its own start
  gain: number; // calibrated steering->curvature gain k
  sharpestCornerDeg: number; // the sharpest corner's angle, as drawn
  totalHeadingDeg: number; // integrated heading over the lap = 360·winding
  driftM: number; // dead-reckoning drift before closure, reconstruction quality
  spanM: number; // bounding-box size, metres
  /** |net turn| / total turn: how one-directional the lap is. Near 0 = balanced, e.g. a figure-8. */
  netTurnRatio: number;
  /** Net revolutions the lap makes: ±1 for an ordinary circuit, 0 for a figure-8 (self-crossing). */
  winding: number;
}

function closure(pts: TrackPoint[]): number {
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Force a known-closed loop shut by spreading the end-to-start drift along the path in
 * proportion to distance travelled. Point 0 stays put; the last point absorbs the full drift;
 * everything between shifts smoothly. Local corner shape is preserved, only global drift goes.
 */
function closeLoop(pts: TrackPoint[]): TrackPoint[] {
  const n = pts.length;
  if (n < 2) return pts;
  const driftX = pts[n - 1]!.x - pts[0]!.x;
  const driftY = pts[n - 1]!.y - pts[0]!.y;

  const cum: number[] = [0];
  for (let i = 1; i < n; i++)
    cum.push(
      cum[i - 1]! +
        Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y),
    );
  const total = cum[n - 1]! || 1;

  return pts.map((p, i) => {
    const f = cum[i]! / total;
    return { ...p, x: p.x - f * driftX, y: p.y - f * driftY };
  });
}

function span(pts: TrackPoint[]): number {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return Math.max(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  );
}

/** Below this net/total turning ratio the lap's left and right cancel, a figure-8, not a loop. */
const BALANCED_RATIO = 0.15;

/**
 * Reconstruct one lap's geometry. Two regimes, told apart by how one-directional the lap is:
 *
 *  - Ordinary circuit (net turning is a clear fraction of total): heading closure gives the true
 *    gain (k0 = 2π / net turn), and corners are drawn at their real angle, including a genuine
 *    >180° hairpin. The reconstruction is faithful, so the hairpin's exit can legitimately swing
 *    the plan-view back across the lap.
 *  - Figure-8 (a track that crosses itself, like Suzuka): its left and right cancel, so net turning
 *    ≈ 0 and k0 blows up, heading closure can't set the scale. But a simple figure-8 turns through
 *    one full circle each way, so its *total absolute* turning is ~720°; pinning the gain to that
 *    sets the scale without capping any corner, so corners keep their true relative angles.
 *
 * The winding number (net revolutions: ±1 for a loop, 0 for a figure-8) sets the heading target,
 * which a small uniform background curvature snaps the lap onto (no start/finish kink); the
 * residual position drift is then distributed to shut the loop.
 */
export function reconstructTrack(lap: Lap, corners: Corner[]): TrackGeometry {
  const frames = [...lap.frames].sort((f1, f2) => f1.ts - f2.ts);
  const n = frames.length;

  // per-step turn (heading change ∝ steering·ds) and arc (ds); rawTurn integrates to net heading.
  // The recorder's steering is negative-for-left, so a right turn (str > 0) must *decrease* the
  // heading to draw clockwise on a North-up (y-up) map, hence the minus sign. Without it the map
  // is mirrored and right-handers render as left-handers.
  const dTurn = new Array<number>(n).fill(0);
  const dArc = new Array<number>(n).fill(0);
  let rawTurn = 0;
  let totalTurn = 0;
  let totalArc = 0;
  for (let i = 1; i < n; i++) {
    const dt = (frames[i]!.ts - frames[i - 1]!.ts) / 1000;
    const arc = (frames[i]!.spd / 3.6) * dt;
    dArc[i] = arc;
    dTurn[i] = -frames[i]!.str * arc;
    rawTurn += dTurn[i]!;
    totalTurn += Math.abs(dTurn[i]!);
    totalArc += arc;
  }
  if (rawTurn === 0 || totalArc === 0) {
    const pts = frames.map((f) => ({ x: 0, y: 0, pos: f.pos, spd: f.spd }));
    return {
      points: pts,
      gain: 0,
      sharpestCornerDeg: 0,
      totalHeadingDeg: 0,
      driftM: 0,
      spanM: 0,
      netTurnRatio: 0,
      winding: 0,
    };
  }

  const netTurnRatio = totalTurn > 0 ? Math.abs(rawTurn) / totalTurn : 0;
  const k0 = (2 * Math.PI) / Math.abs(rawTurn); // heading-closure gain (assumes one revolution)

  // sharpest per-corner turn (pre-gain), only for the sharpest-corner angle shown on the map
  const cornerTurn = new Map<number, number>();
  for (let i = 1; i < n; i++) {
    const c = cornerAtPos(corners, frames[i]!.pos);
    if (c) cornerTurn.set(c.id, (cornerTurn.get(c.id) ?? 0) + dTurn[i]!);
  }
  const sharpestRaw = Math.max(
    0,
    ...[...cornerTurn.values()].map((t) => Math.abs(t)),
  );

  let gain: number;
  let winding: number;
  if (netTurnRatio >= BALANCED_RATIO) {
    // ordinary circuit: k0 is the true gain, corners drawn at their real angle
    gain = k0;
    winding = Math.sign(rawTurn);
  } else {
    // figure-8: net ≈ 0, so pin the scale by its total absolute turning (~720°, one circle each
    // way) rather than capping a corner, corners keep their true relative angles.
    gain = totalTurn > 0 ? (4 * Math.PI) / totalTurn : k0;
    winding = Math.round((gain * rawTurn) / (2 * Math.PI)) || 0; // || 0 normalises -0 to 0
  }

  const naturalHeading = gain * rawTurn;
  const target = 2 * Math.PI * winding;
  // snap heading to exactly 360·winding (small, since natural heading is already near a whole turn)
  const kappaBackground = (target - naturalHeading) / totalArc;

  let theta = 0;
  let x = 0;
  let y = 0;
  const rawPoints: TrackPoint[] = [
    { x, y, pos: frames[0]!.pos, spd: frames[0]!.spd },
  ];
  for (let i = 1; i < n; i++) {
    theta += gain * dTurn[i]! + kappaBackground * dArc[i]!;
    x += dArc[i]! * Math.cos(theta);
    y += dArc[i]! * Math.sin(theta);
    rawPoints.push({ x, y, pos: frames[i]!.pos, spd: frames[i]!.spd });
  }

  const driftM = closure(rawPoints);
  const points = closeLoop(rawPoints);
  return {
    points,
    gain,
    sharpestCornerDeg: (gain * sharpestRaw * 180) / Math.PI, // the sharpest corner as actually drawn
    totalHeadingDeg: (theta * 180) / Math.PI,
    driftM,
    spanM: span(points),
    netTurnRatio,
    winding,
  };
}

/** Map a lap position to the nearest reconstructed point (for placing corner markers). */
function pointAtPos(pts: TrackPoint[], pos: number): TrackPoint {
  return pts.reduce(
    (a, p) => (Math.abs(p.pos - pos) < Math.abs(a.pos - pos) ? p : a),
    pts[0]!,
  );
}

/** Colour a speed as a hue from red (slow) to green (fast). */
function speedColor(spd: number, lo: number, hi: number): string {
  const t = hi > lo ? (spd - lo) / (hi - lo) : 0.5;
  const hue = Math.round(120 * Math.max(0, Math.min(1, t))); // 0=red, 120=green
  return `hsl(${hue} 80% 45%)`;
}

/** Render the reconstructed track as a standalone SVG, coloured by speed, corners marked. */
export function renderTrackSvg(
  geo: TrackGeometry,
  corners: Corner[],
  width = 800,
): string {
  const pts = geo.points;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX || 1;
  const h = Math.max(...ys) - minY || 1;
  const pad = 40;
  const scale = (width - 2 * pad) / w;
  const height = Math.round(h * scale + 2 * pad);
  // SVG y grows downward; flip so the track isn't mirrored top-to-bottom.
  const sx = (x: number) => pad + (x - minX) * scale;
  const sy = (y: number) => height - pad - (y - minY) * scale;

  const speeds = pts.map((p) => p.spd);
  const lo = Math.min(...speeds);
  const hi = Math.max(...speeds);

  // speed-coloured track as a series of short segments
  const segs = pts
    .slice(1)
    .map((p, i) => {
      const a = pts[i]!;
      return `<line x1="${sx(a.x).toFixed(1)}" y1="${sy(a.y).toFixed(1)}" x2="${sx(p.x).toFixed(1)}" y2="${sy(p.y).toFixed(1)}" stroke="${speedColor((a.spd + p.spd) / 2, lo, hi)}" stroke-width="4" stroke-linecap="round"/>`;
    })
    .join("\n");

  const markers = corners
    .map((c) => {
      const p = pointAtPos(pts, c.apexPos);
      const cx = sx(p.x).toFixed(1);
      const cy = sy(p.y).toFixed(1);
      return `<circle cx="${cx}" cy="${cy}" r="6" fill="#111" stroke="#fff" stroke-width="1.5"/>\n<text x="${(sx(p.x) + 9).toFixed(1)}" y="${(sy(p.y) - 9).toFixed(1)}" font-family="sans-serif" font-size="14" fill="#111">${c.name.replace("Turn ", "T")}</text>`;
    })
    .join("\n");

  const start = pointAtPos(pts, 0);
  const startMark = `<circle cx="${sx(start.x).toFixed(1)}" cy="${sy(start.y).toFixed(1)}" r="5" fill="#fff" stroke="#111" stroke-width="2"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
<rect width="${width}" height="${height}" fill="#f7f7f7"/>
<g>
${segs}
${markers}
${startMark}
</g>
<text x="${pad}" y="24" font-family="sans-serif" font-size="13" fill="#555">Reconstructed schematic, ~${Math.round(geo.spanM)} m span, ${geo.winding === 0 ? "figure-8 (self-crossing)" : "single loop"}, sharpest corner ${Math.round(geo.sharpestCornerDeg)}°, colour = speed</text>
</svg>`;
}
