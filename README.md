# Hill Down Racing

A two-mode momentum racer. Third-person lane running on the flat, side-profile
physics on the grades, joined by a 1.2-second **Gate** that announces the switch
instead of springing it.

**One resource ties the modes together.** There is no fuel pickup anywhere in
this game — Momentum *is* the fuel. You earn it on the flat, gravity multiplies
it on descents, climbs spend it. Treat the flat sections as filler and you
arrive at the climb with nothing and stall.

## Run it

```
npm install
npm run dev      # builds, watches src/, serves http://localhost:5173
npm run build    # one-off -> dist/index.html (single self-contained file)
npm test         # headless verification in Chromium
                 # first run: npx playwright install chromium
                 # or point at an existing browser: CHROME_PATH=... npm test
```

`dist/index.html` is fully self-contained — no server needed to play it, just
open the file. three.js is bundled and tree-shaken into it.

## Controls

| | Flat (third person) | Grade (side profile) |
|---|---|---|
| **Move** | swipe ← → / arrows — change lane | — |
| **Jump** | swipe ↑ / W / space | — |
| **Throttle** | automatic | hold right half / → |
| **Brake** | — | hold left half / ← |
| **In the air** | — | throttle lifts the nose, brake drops it |
| **Boost** | tap the meter / B / Shift | same |
| **Pause** | Esc or P | Esc or P |

## Condition — the reason to play this one

The vehicle is a resource, not a camera position. **Momentum** is spent and
re-earned every few seconds; it is how you play a corner. **Condition** only
ever falls, and only comes back if you go and fetch it; it is how you play a
run. Everything the car can do scales with it:

| | healthy | wrecked |
|---|---|---|
| engine power | 100% | 45% |
| climb torque | 100% | 35% |
| momentum ceiling | 100% | 55% |
| lane change rate | 100% | 70% |

Power and torque multiply on a climb, so neglect is felt hardest exactly where
the game was always about husbanding momentum. At zero the engine lets go: the
car pours smoke and rolls to a stop under its own dying momentum. Not a fail
state — an ending.

Flat collisions have three bands, not two. A square hit still ends the run. The
outer half-metre of the box is a **clip** — you caught the corner, and it costs
a fifth of the car instead of the whole run. Repair comes from toolbox crates
in the lanes and a small free top-up at every Gate.

**Condition at the finish is worth up to +50% score**, so a fast careless 3 km
loses to a careful 2.6 km. That is the whole thesis: look after the vehicle.

Damage never touches the brake and barely touches steering — a wrecked car must
always still be able to save itself, or the system stops being a mechanic and
becomes a death sentence issued several seconds in advance.

## The three things that make it work

**The Gate.** A continuous camera arc would change the control scheme under a
player who is still under threat. They die and blame the game. The Gate seals
input, disables collision, swings the camera and banks your momentum in 1.2
seconds — the mode change is *announced*, not sprung. It doubles as the revive
checkpoint, the only sane place for an ad offer, and the only place lane count
or biome may change.

**No air-time bonus — the inverse.** Hill Climb Racing pays you to fly. This
pays you to never leave the ground: cut the throttle at a crest marker and stay
glued for a ×1.35 **Crest Kiss**, chainable across a ridgeline. Being airborne
drains momentum, so mid-air pitch control is damage limitation, not a reward.

**Fairness is a build step.** Five validators run at world-build time and are
asserted by `npm test`:

- `validateClimbs` — simulates every climb headless at the weakest legal entry
  momentum and softens the gradient until it crests. An unwinnable climb cannot
  be generated.
- `validateChasms` — proves the kicker clears run-up **plus** gap width. Game
  and validator share one constant and one launch function so they cannot drift.
- `validateSightRule` — `visible_road_ahead ≥ 1.6 × speed × 0.55 s`. The
  generator derives its spacing *from* this rule rather than being checked
  against it.
- `validateHazards` — keeps rockfalls, overhangs and speed walls clear of every
  launch (meeting one while already committed to the air is not a decision),
  keeps two rockfalls 70 m apart, **sweeps rocks out of every launch run-up**
  (a rock in the approach steals the momentum the chasm validator assumed you
  would arrive with), and simulates each wall's momentum threshold rather than
  guessing it.
- `validatePickups` — moves a lift-drone pod out of any lane whose approach is
  blocked, or drops it. A reward you can see but cannot reach is worse than no
  reward.

## Layout

```
src/game.js      all game + render code (~3,400 lines, no framework)
src/shell.html   HUD, overlays, CSS; __BUNDLE__ is replaced at build time
tools/build.mjs  esbuild bundle -> single-file dist/index.html
tools/verify.mjs headless Chromium test suite
docs/            design bible and per-stage build notes
```

`src/game.js` keeps its engine-agnostic logic (`PATTERNS`, `MISSION_POOL`,
`VEHICLES`, `ROUTES`, the three validators, momentum, the gate state machine)
free of renderer dependencies, so it ports to Unity or Godot with syntax changes
only. The validators belong in CI: an unfair route should be a failed build, not
a support ticket.

## The side view

The grades are not a rest between flat sections. Every 60–75 m of grade carries
a decision: a crest to kiss, a chasm to launch, a rockfall to dodge, an arch to
duck under, a wall to smash. At speed that is one input every ~2 s, which is
deliberately the cadence of the game people play when their internet is down.

- **Rockfalls** are timed against your *predicted arrival*, integrated from the
  momentum equation with your pedals frozen where they are. Holding your input
  is the one answer that can never work.
- **Overhangs** require you to be on the ground — the anti-air hazard.
- **Speed walls** shatter above a momentum threshold and glow green when you
  have it. The wall is the readout.

Mid-air, the pedals have ±0.40 rad of authority. Holding the throttle all the
way across a gap lands you badly, never fatally; what kills you is rotation the
terrain gave you at launch and you failed to cancel.

## Five testing rules, learned the hard way

1. **Drive test loops off `requestAnimationFrame`, never wall-clock timers.**
   A wall-clock loop measures the renderer, not the simulation. Three rounds of
   testing reported the chasms as fair; they were all unclearable. The car had
   simply never reached the gap before the loop gave up.
2. **Read state through the live getters on `window.__hd`.** A snapshot taken at
   boot goes stale the moment the world is rebuilt, and will tell you a route
   switch did nothing.
3. **Neutralise mechanics the test is not about.** The collision test drove 40 m
   into an obstacle, collected a lift drone on the way, flew straight over it,
   and reported that obstacles are not solid.
4. **Aim at an object's live position, not the field it was authored with.** A
   drifter's `lane` is where it started; its `x` is where it is. Steering at
   `lane` missed by two lanes and reported a pass.
5. **Freezing a system by zeroing its tuning constant only works if the code
   does not treat zero as "unset".** A test set `laneRate = 0` to hold the car
   off an obstacle's centreline; the game read `CFG.laneRate || 11`, restored
   the default, and turned every intended clip into a square hit.

## One generation rule

**New content must never perturb an existing random stream.** Adding the repair
crate drew one extra number from the route's shared PRNG, which re-rolled every
generator downstream and silently deleted the only chasm from THE WALL. Content
added later derives its randomness from position instead.

## Status

Playable end to end: title screen, settings, missions, a score multiplier,
revive, vehicle condition and damage, three vehicles, three routes, a
procedural soundtrack, and five build-time fairness validators. 40 headless
checks pass across all three routes.

**Frame rate on real mobile hardware is still unmeasured** — that remains the
main open risk, and it is the one thing this environment cannot answer, since
the verification runs on software GL. The `fx` button in the pause menu reports
whether adaptive quality has demoted itself; if it reads `fx low` on a target
device, the bloom and shadow budget needs revisiting before launch.
