# racemake, stint analysis

A Bun + Hono service that ingests one raw telemetry stint and returns a race engineer's read on
it: cleaned laps, self-discovered corners, where the time was lost, a grounded radio call, and a
reconstructed track map. The stream is treated as untrusted, nothing about the track (sector
lines, corner positions, lap count) is assumed; it's all recovered from the data.

## Quickstart

```bash
bun install
bun run start                       # serve the API on :3000
bun run src/cli.ts                  # print the read for the hard example to the terminal
bun test                            # unit + API e2e tests
bun run check                       # typecheck + lint + tests (what CI runs)
```

Design rationale, every threshold and the ideas tried-and-rejected, is in
[DECISIONS.md](DECISIONS.md).

## API

| Route                       | Returns                                         |
| --------------------------- | ----------------------------------------------- |
| `GET /examples/:name`       | full JSON report (`:name` = `basic` \| `hard`)  |
| `GET /examples/:name/track` | reconstructed track map (SVG)                   |
| `GET /examples/:name/delta` | delta-time trace, worst vs best lap             |
| `POST /analyze`             | full report for an uploaded stint document      |
| `POST /track`               | track map (SVG) for an uploaded stint document  |
| `POST /delta`               | delta-time trace for an uploaded stint document |

`?llm=1` on the report routes uses the guarded LLM radio call (see below), falling back to the
deterministic one. `POST` bodies are a stint document (`{ frames: [...] }`, same schema as the
fixtures); malformed frames get a descriptive `400`. Example:
`curl -X POST :3000/analyze --data-binary @fixtures/hard.telemetry.json`.

## What it does

- **Decode.** Tyre temperatures are fixed-point, the recorder writes `°C × 10`, truncated to an
  `i16`, so a raw `579` is **57.9 °C**, not 579. Every tyre channel is divided by 10 on ingest
  ([decode.ts](src/ingest/decode.ts)); miss it and the whole tyre picture is 10× off. All other
  channels arrive in physical units.
- **Clean & lap detection.** Physically-impossible frames are rejected (the stint has one corrupt
  frame: 4021 km/h / 64510 rpm). A _racing lap_ must be a clean flying lap timed by two
  start/finish crossings, out-laps, in-laps, and pit/stationary laps are excluded. Lap time is
  measured at the interpolated crossing, not the nearest frame.
- **Corners, from the track.** Corners are detected from the median `|steering|` aggregated across
  laps, so they are a property of the _track_, not the driver, the same corner comes out the same
  whether it was braked hard or taken flat. The **apex is the point of maximum curvature**, never
  minimum speed (which would grade the driver against himself). A chicane splits into its two
  corners at the steering reversal.
- **Localise the loss.** A delta-time trace between the best and worst racing laps attributes time
  to each corner (arc + braking approach), then diagnoses the biggest loss from the telemetry —
  brake, entry/exit/apex speeds, throttle timing.
- **Radio call.** Built from a strict facts object and phrased to lead with the _dominant_
  grounded factor, with advice matching the direction of the numbers. A validator rejects any
  call, template or LLM, that names a corner we didn't detect or cites a number we didn't
  compute, so fabrication can't reach the driver.
- **Track map.** The layout is reconstructed by integrating heading from steering and position
  from speed, calibrated so the lap closes. It detects the **winding number**: an ordinary circuit
  winds ±1; a **figure-8** (a track that crosses itself) nets 0. It's a schematic of corner
  sequence and character, not a survey.

## Fixtures

- [`fixtures/hard.telemetry.json`](fixtures/hard.telemetry.json), the recorded stint: a single
  loop with a genuine >180° hairpin. Worst lap loses ~0.55 s, 80 % of it at one flat corner the
  driver needlessly braked for.
- [`fixtures/basic.telemetry.json`](fixtures/basic.telemetry.json), a balanced figure-8 track
  (net steering ≈ 0); reconstructs as a self-crossing layout.

## Layout

```text
src/
  index.ts            Hono app + routes
  cli.ts              terminal read
  analyze.ts          pipeline orchestrator + report serialization
  ingest/             decode (fixed-point) · clean (frame validity) · validate (upload schema)
  laps/segment.ts     lap classification, crossing-interpolated times
  track/              model · corners (entry/apex/exit) · geometry (map + winding)
  analysis/           delta trace · loss localisation · diagnostics
  radio/              facts · guarded call (deterministic + optional LLM)
tests/                unit + API e2e tests (fixtures-driven)
```

## Notes & limits

- Detection thresholds are derived from each stint's own distribution (corner enter/exit from the
  steering baseline-to-peak range; racing-lap band from the median), so they travel to other
  tracks and cars rather than being hard-coded to this one.
- The track map is a **schematic**: a genuinely >180° hairpin can self-touch in plan view, and a
  balanced figure-8 is the hard case for steering-only reconstruction (higher residual drift).
- The optional LLM (`?llm=1`) needs `ANTHROPIC_API_KEY`; the validator guarding it catches
  fabricated corners and digits (a number spelled in words would slip the digit check, the system
  prompt forbids it, but the digit guard is the hard stop). Model via `RADIO_LLM_MODEL`.

## Sample output for `hard.telemetry.json`

```json
{
  "meta": {
    "schema": "racemake.telemetry.stint.v1",
    "sessionId": "7f3a9c1e-0b52-4d84-9a6e-2c1d5f8b41a0",
    "recorder": {
      "name": "racemake-agent",
      "version": "0.1.2874"
    },
    "frameCount": 7195
  },
  "cleaning": {
    "totalFrames": 7195,
    "cleanFrames": 7194,
    "rejectedFrames": 1,
    "rejectionReasons": [
      {
        "index": 3523,
        "lap": 2,
        "pos": 0.971,
        "reasons": ["spd out of range: 4021.4", "rpm out of range: 64510"]
      }
    ]
  },
  "laps": [
    {
      "lapNumber": 0,
      "kind": "out-lap",
      "lapTimeMs": null,
      "frameCount": 962,
      "minSpeed": 55.2,
      "maxGapMs": 145
    },
    {
      "lapNumber": 1,
      "kind": "racing",
      "lapTimeMs": 73789,
      "frameCount": 1272,
      "minSpeed": 83.2,
      "maxGapMs": 2672
    },
    {
      "lapNumber": 2,
      "kind": "racing",
      "lapTimeMs": 73518,
      "frameCount": 1319,
      "minSpeed": 83.7,
      "maxGapMs": 138
    },
    {
      "lapNumber": 3,
      "kind": "racing",
      "lapTimeMs": 74069,
      "frameCount": 1317,
      "minSpeed": 83.5,
      "maxGapMs": 149
    },
    {
      "lapNumber": 4,
      "kind": "racing",
      "lapTimeMs": 73590,
      "frameCount": 1301,
      "minSpeed": 83.5,
      "maxGapMs": 137
    },
    {
      "lapNumber": 5,
      "kind": "in-lap",
      "lapTimeMs": null,
      "frameCount": 1023,
      "minSpeed": 0,
      "maxGapMs": 350
    }
  ],
  "corners": [
    {
      "id": 1,
      "name": "Turn 1",
      "direction": "right",
      "startPos": 0.051,
      "apexPos": 0.075,
      "endPos": 0.103,
      "apexSteerDeg": 95.125,
      "modelMinSpeed": 118.05,
      "confidence": 0.925
    },
    {
      "id": 2,
      "name": "Turn 2",
      "direction": "left",
      "startPos": 0.193,
      "apexPos": 0.205,
      "endPos": 0.223,
      "apexSteerDeg": 34.233,
      "modelMinSpeed": 212.844,
      "confidence": 0.572
    },
    {
      "id": 3,
      "name": "Turn 3",
      "direction": "right",
      "startPos": 0.298,
      "apexPos": 0.329,
      "endPos": 0.367,
      "apexSteerDeg": 117.975,
      "modelMinSpeed": 83.85,
      "confidence": 1
    },
    {
      "id": 4,
      "name": "Turn 4",
      "direction": "left",
      "startPos": 0.441,
      "apexPos": 0.46,
      "endPos": 0.483,
      "apexSteerDeg": 61.9,
      "modelMinSpeed": 149.559,
      "confidence": 0.732
    },
    {
      "id": 5,
      "name": "Turn 5",
      "direction": "right",
      "startPos": 0.587,
      "apexPos": 0.6,
      "endPos": 0.618,
      "apexSteerDeg": 39.959,
      "modelMinSpeed": 187.56,
      "confidence": 0.605
    },
    {
      "id": 6,
      "name": "Turn 6",
      "direction": "right",
      "startPos": 0.715,
      "apexPos": 0.74,
      "endPos": 0.769,
      "apexSteerDeg": 88.02,
      "modelMinSpeed": 108.013,
      "confidence": 0.884
    },
    {
      "id": 7,
      "name": "Turn 7",
      "direction": "left",
      "startPos": 0.855,
      "apexPos": 0.875,
      "endPos": 0.9,
      "apexSteerDeg": 66.175,
      "modelMinSpeed": 133.988,
      "confidence": 0.757
    }
  ],
  "cornerThresholds": {
    "baseline": 0.179,
    "peak": 86.502,
    "enter": 21.76,
    "exit": 10.537
  },
  "loss": {
    "bestLap": 2,
    "worstLap": 3,
    "gapMs": 551,
    "primaryShare": 0.799,
    "diagnosis": {
      "cornerId": 2,
      "cornerName": "Turn 2",
      "deltaMs": 314,
      "approachDeltaMs": 127,
      "lossMs": 440,
      "best": {
        "lapNumber": 2,
        "entrySpeed": 216.6,
        "apexSpeed": 216.943,
        "minSpeed": 213.7,
        "exitSpeed": 240.9,
        "maxBrake": 0.01,
        "braked": false,
        "brakePos": null,
        "fullThrottlePos": null,
        "peakSteerDeg": 34.3,
        "apexGear": 6
      },
      "worst": {
        "lapNumber": 3,
        "entrySpeed": 182.5,
        "apexSpeed": 182.712,
        "minSpeed": 177.2,
        "exitSpeed": 228.9,
        "maxBrake": 0.4,
        "braked": true,
        "brakePos": 0.193,
        "fullThrottlePos": null,
        "peakSteerDeg": 38.3,
        "apexGear": 5
      },
      "observations": [
        "min speed 177 vs 214 km/h on best (-37)",
        "braked to 0.40 where the best lap took it flat (brake 0.01)",
        "entry speed 183 vs 217 km/h (-34)",
        "exit speed 229 vs 241 km/h (-12)"
      ]
    },
    "cornerRanking": [
      {
        "cornerId": 2,
        "cornerName": "Turn 2",
        "lossMs": 440,
        "arcMs": 314,
        "approachMs": 127
      },
      {
        "cornerId": 3,
        "cornerName": "Turn 3",
        "lossMs": 42,
        "arcMs": 24,
        "approachMs": 18
      },
      {
        "cornerId": 6,
        "cornerName": "Turn 6",
        "lossMs": 16,
        "arcMs": 15,
        "approachMs": 1
      },
      {
        "cornerId": 7,
        "cornerName": "Turn 7",
        "lossMs": 13,
        "arcMs": 15,
        "approachMs": -2
      },
      {
        "cornerId": 4,
        "cornerName": "Turn 4",
        "lossMs": 12,
        "arcMs": 11,
        "approachMs": 1
      },
      {
        "cornerId": 1,
        "cornerName": "Turn 1",
        "lossMs": 10,
        "arcMs": 10,
        "approachMs": 0
      },
      {
        "cornerId": 5,
        "cornerName": "Turn 5",
        "lossMs": 9,
        "arcMs": 9,
        "approachMs": 0
      }
    ]
  },
  "diagnostics": {
    "vmax": {
      "vmaxKmh": 256.3,
      "pinnedSharePct": 24.016,
      "perLapMax": [255.8, 256.3, 256.3, 256.3]
    },
    "tyres": {
      "meanC": {
        "fl": 99.713,
        "fr": 95.613,
        "rl": 94.612,
        "rr": 91.579
      },
      "maxC": {
        "fl": 117.8,
        "fr": 112.7,
        "rl": 104.7,
        "rr": 101.6
      },
      "hottest": "fl",
      "frontRearSpreadC": 4.568,
      "leftRightSpreadC": 3.567
    }
  },
  "radioCall": "Lap 3, Turn 2 (left): you braked to 0.40 and lost the entry \u2014 down to 177 km/h, where your best lap ran it flat at 214. It's a flat kink \u2014 off the brake, take it flat. That corner cost you 0.4s \u2014 80% of the lap."
}
```
