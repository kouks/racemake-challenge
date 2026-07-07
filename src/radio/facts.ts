/**
 * Assemble the facts a radio call is allowed to use.
 *
 * This is the contract between the analysis and the words. Everything here is a number we
 * computed; the call (template or LLM) may only speak about what is in this object, and the
 * validator in call.ts enforces that. Nothing about the car, the track name, or the driver's
 * feelings lives here, only what the frames prove.
 */

import type { CornerDiagnosis, LossReport } from "../analysis/loss.ts";
import type { Corner } from "../track/corners.ts";

export interface RadioFacts {
  worstLap: number;
  bestLap: number;
  gapMs: number;
  corner: {
    id: number;
    name: string;
    direction: "left" | "right";
    apexGear: number | null;
    confidence: number;
  };
  lossMs: number; // time lost at this corner (arc + approach)
  lossShare: number; // fraction of the lap-time gap
  minSpeedWorst: number;
  minSpeedBest: number;
  minSpeedDelta: number;
  maxBrakeWorst: number;
  maxBrakeBest: number;
  bestTookFlat: boolean; // best lap through here on brake < BRAKE_ON
  entrySpeedWorst: number;
  entrySpeedBest: number;
  exitSpeedWorst: number;
  exitSpeedBest: number;
  /** The grounded observation strings from the diagnosis, verbatim. */
  observations: string[];
}

export function buildRadioFacts(
  loss: LossReport,
  corners: Corner[],
): RadioFacts | null {
  const d: CornerDiagnosis | undefined = loss.diagnosis ?? undefined;
  if (!d?.best || !d.worst) return null;
  const corner = corners.find((c) => c.id === d.cornerId);
  if (!corner) return null;

  return {
    worstLap: loss.worstLap,
    bestLap: loss.bestLap,
    gapMs: loss.gapMs,
    corner: {
      id: corner.id,
      name: corner.name,
      direction: corner.direction,
      apexGear: d.worst.apexGear,
      confidence: corner.confidence,
    },
    lossMs: d.lossMs,
    lossShare: loss.primaryShare,
    minSpeedWorst: d.worst.minSpeed,
    minSpeedBest: d.best.minSpeed,
    minSpeedDelta: d.worst.minSpeed - d.best.minSpeed,
    maxBrakeWorst: d.worst.maxBrake,
    maxBrakeBest: d.best.maxBrake,
    bestTookFlat: !d.best.braked,
    entrySpeedWorst: d.worst.entrySpeed,
    entrySpeedBest: d.best.entrySpeed,
    exitSpeedWorst: d.worst.exitSpeed,
    exitSpeedBest: d.best.exitSpeed,
    observations: d.observations,
  };
}
