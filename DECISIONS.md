# Decisions & justifications

Why the numbers are what they are, and, just as important, the ideas I tried and **rejected**.
The guiding rule throughout: a threshold should come from the stint's _own_ distribution or a
physical bound, never a magic constant fitted to this one track.

## Thresholds

- **Frame rejection, spd ≤ 360 km/h, rpm ≤ 12000** (`ingest/clean.ts`). Physical ceilings, set
  far above anything real (max legit speed 256, rpm ~8800), so they only ever fire on genuine
  corruption, the one 4021 km/h / 64510 rpm frame. Not percentile-based: a hard physical bound is
  clearer and can't drift with the data.
- **Corner enter/exit, 0.25 and 0.12 of the way from baseline to peak** (`track/corners.ts`).
  Scale-free. `baseline` = mean of the calmest 40% of steering magnitude (straight-line noise);
  `peak` = its 95th percentile (a characteristic corner). A corner starts a quarter of the way
  from straight toward peak and ends at an eighth (hysteresis, so a wobble doesn't split one
  corner). Independent of steering ratio, so it travels across cars/tracks, on the hard stint
  these _emerge_ as ~21.8° / ~10.5°, never set.
- **Min corner length 1% of lap; merge gap < 1%, same-direction only** (`track/corners.ts`).
  Drops sub-corner slivers; stitches a corner a brief steering dip split in two. Merging is
  same-direction-only so a chicane (a steering reversal) stays two corners.
- **Racing lap, full coverage, min speed > 5 km/h, duration within ±25% of median, no gap across
  the start/finish line** (`laps/segment.ts`). "The lap counter incremented" ≠ "a clean flying lap
  happened." 5 km/h = effectively stopped (pit/park); ±25% catches a pit/spin without rejecting a
  merely-slow lap. A telemetry gap _inside_ a lap is a coverage caveat, not a disqualifier, only a
  gap across the timing line corrupts the lap time.
- **Coverage gap = 300 ms** (`track/model.ts`). A grid point a lap only "reaches" by interpolating
  across a >300 ms hole (~5 missed frames at 18 Hz) is treated as uncovered by that lap, so a
  dropped-frame stretch can't invent geometry.
- **Brake-on = 0.10, full-throttle = 0.95** (`analysis/cornerMetrics.ts`). Pedal deadband —
  below/above is trail/noise vs committed. Not track-specific.
- **Radio-call speed floor = 4 km/h** (`radio/call.ts`). The smallest speed delta worth a call.
  Below it the call says "nothing decisive" rather than dressing up noise, the reason the basic
  fixture's 1 km/h apex difference must _not_ become a coaching point.
- **Balanced-track ratio = 0.15** (`track/geometry.ts`). abs(net turn) / total turn. Above it the
  lap is one-directional (an ordinary loop, winding ±1); below it left and right cancel (a
  figure-8, winding 0). The hard stint is 0.43, the basic fixture 0.03, a wide, unambiguous
  margin.

## Corner detection, the two properties the brief demanded

- **Same corner however it's driven.** Detection runs on the _median_ steering magnitude across
  all racing laps, so the flat lap and the hard-braking lap through the same corner feed the same
  point. On the hard stint, Turn 2 is taken near-flat on three laps and braked on one; its apex
  moves < 0.002 of a lap between those subsets (test: `corners.test.ts`).
- **Apex = maximum curvature, not minimum speed.** Minimum speed is where _this driver_ chose to
  be slowest, using it would grade the driver against himself. Max steering magnitude is a
  property of the track.

## Ideas I tried and rejected (mainly touching the track layout generation)

Each was a plausible hypothesis, tested against the data and dropped. The reasoning matters more
than the code.

- **Position-closure to calibrate the track-map gain.** "Pick the steering→curvature gain that
  makes the lap return to its start." Rejected: a path wound many times too tightly still drifts
  back near its origin, so a **spiral** satisfies position closure. Switched to _heading_ closure
  (one lap = one revolution), which a spiral does not satisfy.
- **Forcing 360° on every lap.** Assuming every lap is a single loop made the balanced `basic`
  fixture spiral. Root cause: it's a **figure-8**, it turns +360° one way and −360° the other,
  netting 0. Fixed by detecting the **winding number** from the net/total ratio instead of
  assuming ±1.
- **Tyre slip / understeer explains the >180° hairpin.** Physically motivated (`κ = str/(1+c·V²)`)
  and tested by scanning `c` for minimum drift. Rejected with numbers: at the grip limit every
  corner pulls ~1.3 g, so understeer is a roughly constant ~4° steering penalty, which as a
  _fraction_ of steering is largest at the fast corners (~10%) and smallest at the hairpin (~3%),
  the opposite of what the hypothesis needs. No slip model shrank the hairpin.
- **Over-rotation (using track width) explains the >180° hairpin.** Also rejected: over a corner
  bounded by straights the car's slip ≈ 0, so _net_ heading change = the geometric corner angle;
  momentary over-rotation nets out. The data shows **no countersteer** at any corner and ±1° mean
  steering on the straights, no borrowed rotation. Independently, the 84 km/h apex ⇒ ~42 m radius
  ⇒ genuinely >180°. The hairpin really is a >180° corner; the reconstruction is right.
- **Steering saturation as the curvature model.** `κ = str/(1+c·|str|)` closed the loop ~10×
  better but made the hairpin _bigger_ (it flattens all corners toward equal, so heading tracks
  arc length). Dropped in favour of drawing true angles for ordinary loops.
- **Flagging a balanced track as "unreliable."** An earlier stopgap. Replaced once the real cause
  (figure-8 topology) was understood, it isn't unreliable, it's a different, valid layout.

## Honest limitations

- The **track map is a schematic**, not a survey: a genuine >180° hairpin can self-touch in plan
  view (correct, not a bug), and the balanced figure-8 has higher residual reconstruction drift.
- The **radio LLM guardrail** catches fabricated digits and wrong corner numbers; a number spelled
  in words ("two seconds") would slip the digit check, the system prompt forbids it, but the digit
  guard is the hard stop.
- **Confidence** is surfaced (per corner, and a low-confidence path in the radio call) rather than
  hidden, an honest "low confidence here" beats a confident wrong answer.
