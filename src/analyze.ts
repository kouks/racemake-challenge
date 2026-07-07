/**
 * The analysis pipeline, composed. Runs the full read on a stint document and holds every
 * computed object. The HTTP layer (index.ts) and the CLI both call `analyzeStint` and then
 * serialize whichever slice they need, the heavy arrays (raw frames, delta traces) are kept
 * out of the default report and exposed on dedicated routes.
 */

import type { CornerLapMetrics } from "./analysis/cornerMetrics.ts";
import {
  type TyreDiagnostic,
  tyreDiagnostic,
  type VmaxDiagnostic,
  vmaxDiagnostic,
} from "./analysis/diagnostics.ts";
import {
  type CornerDiagnosis,
  type LossReport,
  localiseLoss,
} from "./analysis/loss.ts";
import { cleanFrames, type FrameRejection } from "./ingest/clean.ts";
import { decodeFrames } from "./ingest/decode.ts";
import { type Lap, racingLaps, segmentLaps } from "./laps/segment.ts";
import { buildRadioFacts, type RadioFacts } from "./radio/facts.ts";
import { type Corner, detectCorners } from "./track/corners.ts";
import { reconstructTrack, type TrackGeometry } from "./track/geometry.ts";
import { buildTrackModel, type TrackModel } from "./track/model.ts";
import type { StintDocument } from "./types.ts";

export interface Analysis {
  doc: StintDocument;
  rejected: FrameRejection[];
  laps: Lap[];
  racing: Lap[];
  model: TrackModel;
  corners: Corner[];
  thresholds: { baseline: number; peak: number; enter: number; exit: number };
  loss: LossReport | null;
  facts: RadioFacts | null;
  diagnostics: {
    vmax: VmaxDiagnostic | null;
    tyres: TyreDiagnostic | null;
  };
  /** Reconstructed track geometry, used to render the SVG map; not serialized in the report. */
  geometry: TrackGeometry | null;
}

export function analyzeStint(doc: StintDocument): Analysis {
  const { clean, rejected } = cleanFrames(decodeFrames(doc.frames));
  const laps = segmentLaps(clean);
  const racing = racingLaps(laps);
  const model = buildTrackModel(laps);
  const { corners, thresholds } = detectCorners(model);
  const loss = localiseLoss(racing, corners);
  const facts = loss ? buildRadioFacts(loss, corners) : null;

  const best = racing.length
    ? racing.reduce((a, b) => (b.lapTimeMs! < a.lapTimeMs! ? b : a))
    : null;
  const geometry = best ? reconstructTrack(best, corners) : null;

  return {
    doc,
    rejected,
    laps,
    racing,
    model,
    corners,
    thresholds,
    loss,
    facts,
    diagnostics: { vmax: vmaxDiagnostic(laps), tyres: tyreDiagnostic(laps) },
    geometry,
  };
}

// ---- serialization helpers: keep raw frames / long arrays out of JSON responses ----

/** Round a degree / position / speed field to 3 decimal places. */
const r3 = (x: number) => +x.toFixed(3);

export function lapSummary(l: Lap) {
  return {
    lapNumber: l.lapNumber,
    kind: l.kind,
    lapTimeMs: l.lapTimeMs !== null ? Math.round(l.lapTimeMs) : null,
    frameCount: l.frames.length,
    minSpeed: r3(l.minSpeed),
    maxGapMs: Math.round(l.maxGapMs),
  };
}

function cornerSummary(c: Corner) {
  return {
    id: c.id,
    name: c.name,
    direction: c.direction,
    startPos: r3(c.startPos),
    apexPos: r3(c.apexPos),
    endPos: r3(c.endPos),
    apexSteerDeg: r3(c.apexSteerDeg),
    modelMinSpeed: r3(c.modelMinSpeed),
    confidence: r3(c.confidence),
  };
}

/** Per-lap corner metrics, rounded for output. */
function metricsSummary(m: CornerLapMetrics) {
  return {
    lapNumber: m.lapNumber,
    entrySpeed: r3(m.entrySpeed),
    apexSpeed: r3(m.apexSpeed),
    minSpeed: r3(m.minSpeed),
    exitSpeed: r3(m.exitSpeed),
    maxBrake: r3(m.maxBrake),
    braked: m.braked,
    brakePos: m.brakePos !== null ? r3(m.brakePos) : null,
    fullThrottlePos: m.fullThrottlePos !== null ? r3(m.fullThrottlePos) : null,
    peakSteerDeg: r3(m.peakSteerDeg),
    apexGear: m.apexGear,
  };
}

function diagnosisSummary(d: CornerDiagnosis) {
  return {
    cornerId: d.cornerId,
    cornerName: d.cornerName,
    deltaMs: Math.round(d.deltaMs),
    approachDeltaMs: Math.round(d.approachDeltaMs),
    lossMs: Math.round(d.lossMs),
    best: d.best ? metricsSummary(d.best) : null,
    worst: d.worst ? metricsSummary(d.worst) : null,
    observations: d.observations,
  };
}

/** The full default report, every headline number, no heavy arrays. */
export function buildReport(a: Analysis) {
  return {
    meta: {
      schema: a.doc.schema,
      sessionId: a.doc.session_id,
      recorder: a.doc.recorder,
      frameCount: a.doc.frame_count,
    },
    cleaning: {
      totalFrames: a.doc.frames.length,
      cleanFrames: a.doc.frames.length - a.rejected.length,
      rejectedFrames: a.rejected.length,
      rejectionReasons: a.rejected.map((r) => ({
        index: r.index,
        lap: r.frame.lap,
        pos: r3(r.frame.pos),
        reasons: r.reasons,
      })),
    },
    laps: a.laps.map(lapSummary),
    corners: a.corners.map(cornerSummary),
    cornerThresholds: {
      baseline: r3(a.thresholds.baseline),
      peak: r3(a.thresholds.peak),
      enter: r3(a.thresholds.enter),
      exit: r3(a.thresholds.exit),
    },
    loss: a.loss
      ? {
          bestLap: a.loss.bestLap,
          worstLap: a.loss.worstLap,
          gapMs: Math.round(a.loss.gapMs),
          primaryShare: r3(a.loss.primaryShare),
          diagnosis: a.loss.diagnosis
            ? diagnosisSummary(a.loss.diagnosis)
            : null,
          cornerRanking: a.loss.cornerDiagnoses.map((d) => ({
            cornerId: d.cornerId,
            cornerName: d.cornerName,
            lossMs: Math.round(d.lossMs),
            arcMs: Math.round(d.deltaMs),
            approachMs: Math.round(d.approachDeltaMs),
          })),
        }
      : null,
    diagnostics: {
      vmax: a.diagnostics.vmax
        ? {
            vmaxKmh: r3(a.diagnostics.vmax.vmaxKmh),
            pinnedSharePct: r3(a.diagnostics.vmax.pinnedSharePct),
            perLapMax: a.diagnostics.vmax.perLapMax.map(r3),
          }
        : null,
      tyres: a.diagnostics.tyres
        ? {
            meanC: mapTyre(a.diagnostics.tyres.meanC),
            maxC: mapTyre(a.diagnostics.tyres.maxC),
            hottest: a.diagnostics.tyres.hottest,
            frontRearSpreadC: r3(a.diagnostics.tyres.frontRearSpreadC),
            leftRightSpreadC: r3(a.diagnostics.tyres.leftRightSpreadC),
          }
        : null,
    },
  };
}

function mapTyre(t: { fl: number; fr: number; rl: number; rr: number }) {
  return { fl: r3(t.fl), fr: r3(t.fr), rl: r3(t.rl), rr: r3(t.rr) };
}

/** The delta-time trace (worst vs best racing lap), downsampled for transport. Null if no loss. */
export function deltaSummary(a: Analysis) {
  if (!a.loss) return null;
  const t = a.loss.trace;
  const step = Math.max(1, Math.floor(t.grid.length / 200)); // ~200 samples across the lap
  const samples: Array<{ pos: number; deltaMs: number }> = [];
  for (let i = 0; i < t.grid.length; i += step) {
    samples.push({
      pos: r3(t.grid[i]!),
      deltaMs: Math.round(t.cumulativeMs[i]!),
    });
  }
  return {
    bestLap: t.bestLap,
    worstLap: t.worstLap,
    totalMs: Math.round(t.totalMs),
    samples,
  };
}
