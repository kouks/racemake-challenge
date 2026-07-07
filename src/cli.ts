/**
 * CLI: print the engineer's read on a stint to the terminal.
 *   bun run src/cli.ts [path-to-stint.json]
 */

import { analyzeStint } from "./analyze.ts";
import { renderTemplate } from "./radio/call.ts";
import { buildRadioFacts } from "./radio/facts.ts";
import type { StintDocument } from "./types.ts";

const path =
  process.argv[2] ?? process.env.STINT_PATH ?? "fixtures/hard.telemetry.json";
const doc = JSON.parse(await Bun.file(path).text()) as StintDocument;
const a = analyzeStint(doc);

console.log(`\n=== stint ${doc.session_id}, ${doc.frames.length} frames ===\n`);

console.log(
  "RECORDER: tyre temps are Celsius×10 (fixed-point). Dropped",
  a.rejected.length,
  "corrupt frame(s):",
);
for (const r of a.rejected)
  console.log(
    `  frame ${r.index} (lap ${r.frame.lap}): ${r.reasons.join("; ")}`,
  );

console.log("\nLAPS:");
for (const l of a.laps) {
  const t =
    l.lapTimeMs !== null ? `${(l.lapTimeMs / 1000).toFixed(3)}s` : "  -    ";
  console.log(
    `  lap ${l.lapNumber}  ${t}  ${l.kind.padEnd(8)}${l.isRacing ? "*" : " "}  ${l.notes[l.notes.length - 1] ?? ""}`,
  );
}

console.log(
  "\nCORNERS (thresholds from data, enter",
  `${a.thresholds.enter.toFixed(1)}°, exit`,
  `${a.thresholds.exit.toFixed(1)}°):`,
);
for (const c of a.corners) {
  console.log(
    `  ${c.name} ${c.direction.padEnd(5)} apex@${c.apexPos.toFixed(3)} (${c.apexSteerDeg.toFixed(0)}°, ~${c.modelMinSpeed.toFixed(0)} km/h) conf ${c.confidence.toFixed(2)}`,
  );
}

if (a.loss) {
  console.log(
    `\nLOSS: worst L${a.loss.worstLap} ${(a.loss.worstTimeMs / 1000).toFixed(3)}s vs best L${a.loss.bestLap} ${(a.loss.bestTimeMs / 1000).toFixed(3)}s = +${Math.round(a.loss.gapMs)}ms`,
  );
  const d = a.loss.diagnosis;
  if (d) {
    console.log(
      `  most lost at ${d.cornerName}: ${Math.round(d.lossMs)}ms (${Math.round(a.loss.primaryShare * 100)}% of the gap)`,
    );
    for (const o of d.observations) console.log(`    - ${o}`);
  }
}

const vmax = a.diagnostics.vmax;
if (vmax) {
  console.log(
    `\nVMAX: top speed pinned at ${vmax.vmaxKmh.toFixed(0)} km/h ${vmax.pinnedSharePct.toFixed(0)}% of the time.`,
  );
}
const tyres = a.diagnostics.tyres;
if (tyres) {
  console.log(
    `TYRES: ${tyres.hottest.toUpperCase()} hottest (peak ${tyres.maxC[tyres.hottest].toFixed(1)} °C); ` +
      `fronts ${tyres.frontRearSpreadC >= 0 ? "hotter" : "cooler"} than rears by ${Math.abs(tyres.frontRearSpreadC).toFixed(1)} °C.`,
  );
}

const facts = a.loss ? buildRadioFacts(a.loss, a.corners) : null;
if (facts) console.log(`\nRADIO:\n  "${renderTemplate(facts)}"\n`);
