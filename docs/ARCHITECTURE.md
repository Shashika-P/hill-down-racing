# Hill Down Racing — architecture

Current: **v0.16.0**, 171 checks green. Source is now game.js plus platform.js (native bridge), savesync.js (schema+merge), cloudsync.js (sync state machine); fonts are inlined from node_modules by tools/build.mjs (run npm install first).

---

## The shape of it

One game, two halves, joined by a Gate:

- **Flat sections** — third-person, 3 to 5 lanes, swipe or tap to change lane,
  tap to jump. Subway Surfers grammar.
- **Grade sections** — side-view physics. Two pedals; in the air the same two
  pedals rotate the car, and landing angle decides whether you keep going.
  Hill Climb grammar.
- **The Gate** — the transition, and the game's till. Crossing it banks your
  chain, stamps your momentum, repairs a little damage, and sets the
  checkpoint.

Plus two overlays that ride on top of the same route: the **flight** (a glider
section every few kilometres) and the **rest area** (a pull-in and a shop).

---

## Build

```
src/game.js      ~6,900 lines — the whole game
src/shell.html   ~900 lines — HUD markup, all CSS, the __BUNDLE__ marker
        |
        |  mirror to pkg/src/ (MANDATORY before every build)
        v
pkg/tools/build.mjs   esbuild, IIFE, minified, three.js 0.169.0 bundled in
        v
pkg/dist/index.html   ~875 KB, self-contained, zero network requests
```

**Mirror `src/` into `pkg/src/` before every build.** The build reads
`pkg/src/`. Editing `src/` and building without copying is the fastest way to
spend twenty minutes debugging a change that was never compiled.

```bash
cp src/game.js pkg/src/game.js && cp src/shell.html pkg/src/shell.html
cd pkg && npm run build
```

That single `dist/index.html` is the entire game. It is what goes into the
Android assets folder.

---

## Test

```bash
cd pkg && CHROME_PATH=<chromium> npm test     # 118 checks, ~7 minutes
```

`pkg/tools/verify.mjs` boots the built bundle in headless Chromium with
SwiftShader software GL and drives it. Its header documents the four rules
that were learned the hard way; read them before adding a check.

The suite covers, roughly: route generation and every fairness validator
across three routes and both rulesets; the physics of landing, chasms,
rockfalls, overhangs and speed walls; the condition and damage economy;
frame-rate independence; the daily, ghost and streak; the shop and upgrade
economy; gear; the flight; the rest area and store; and the whole v0.14.0
core-loop redesign.

Run it against a **built** bundle, never against source.

---

## Simulation

**Fixed timestep, 1/120 s.** `MAX_STEPS = 6`, `MAX_FRAME = 0.25`, with render
interpolation on the real frame time so the camera is as smooth as the panel
allows rather than quantised to the tick.

Everything time-dependent uses `damp(k, dt) = 1 - Math.exp(-k * dt)`. There is
no `clamp(dt * k, 0, 1)` anywhere and there must not be: the same sim time has
to give the same result at 30, 60, 90 and 120 Hz, and there is a check for it.

Watch out for 90 Hz panels: 1/120 s steps into a 90 Hz frame is 1.33 steps per
frame, so anything that assumes one step per rendered frame produces a visible
30 Hz throb.

---

## The score, post-v0.14.0

```
flow    += metres * (1 + M / 250)        accrued live, every step
banked  += chainVal * chainMul * 8       at each Gate, and only there
score    = (flow + banked + events + z*0.15) * levelMult * conditionBonus
```

Three things follow from that, and they are the design:

1. **Momentum is the multiplier.** A climb is a tax on it; the flat is where
   you rebuild it; a crest kiss is how you refuse to pay.
2. **The chain is at risk until a Gate.** It decays over 165 m of *road*, not
   seconds, so the speed ramp cannot soften it. Value is triangular, so early
   links are worth most and a long chain is simultaneously more valuable and
   more fragile.
3. **Distance is a stat, not the score.** It is monotone in the ramp, so
   scoring by distance means the ramp is doing the scoring, not the player.

---

## Systems map

| System | Where | Notes |
|---|---|---|
| Route generation | `buildRoute`, `buildFlatContent`, `buildGradeContent` | Seeded PRNG (`mulberry32`) |
| Fairness validators | `validateClimbs/Chasms/SightRule/Hazards/Pickups/Reach` | Run at generation |
| Spacing | `sightGap`, `barGap`, `clusterWindow` | Max of reaction, landing and crossing requirements |
| Rulesets | `RULES.survival` / `RULES.rush` | World is REBUILT on switch; spacing derives from ruleset speed |
| Flat update | `updateFlat` | Lanes, jump, the fast line, flow |
| Grade update | `updateGrade` | Two-pedal physics, air rotation, landing verdict |
| Chain | `bumpCombo`, `bankChain`, `breakChain` | Score multiplier, distance decay, banks at Gate |
| Condition | `damage`, `repair`, `seize`, `condK` | Survival Drive only |
| Economy | `UP_TRACKS`, `BOOST_TIERS`, `GEAR`, `REST_ITEMS` | Measured, not guessed |
| Unlocks | `UNLOCKS`, `unlocked()`, `announceUnlocks()` | Progressive disclosure by run count |
| Missions | `MISSION_POOL`, `rollMissions` | Three tiers by session length, endowed progress |
| Daily | `dailyPlan`, `startDaily`, `shareText` | Seeded, one attempt, shareable grid |
| Rendering | `updateCamera`, `renderPost`, `perf` | Trauma shake, adaptive resolution |

---

## Performance

Adaptive quality reduces **resolution before it drops effects** — a 12 percent
resolution drop is nearly invisible in motion, losing shadows is not. Three
levels: 2 = bloom and shadows, 1 = shadows, 0 = no post chain at all.

`window.hdInfo()` reports what the game is really doing: measured refresh rate,
device pixel ratio, the resolution scale it settled on, quality level, draw
calls and triangle count. Budget: under 100 draw calls, scale holding at 1.0,
level holding at 2.

---

## Android

`pkg/android/` — Flutter shell plus a native `GameActivity`.

**The game does not run inside a Flutter widget**, deliberately. Flutter's
default Android embedding redirects an embedded view's `draw()` into a
`SurfaceTexture` that the raster thread then composites, which makes your
effective rate `min(WebView fps, Flutter fps)` plus a full-screen GPU copy
every frame. Fine for a settings page, fatal for a game trying to hold 120.

So Flutter owns the store, settings and account; the game gets a clean
Activity with nothing between the WebView and the display.

`pkg/android/SETUP.md` has the full procedure, the device matrix, and the
specific things that bite — among them: never `setLayerType(SOFTWARE)`, never
`appCategory="game"` (Android 15 caps those UIDs at 60 fps), and never
`file:///android_asset/` (opaque origin).

---

## Adding a feature — the checklist

1. Research it. Grade the evidence.
2. Check it against the design spine and the "do not build" list.
3. Write it in `src/game.js` and `src/shell.html`.
4. **If it consumes randomness, hash it from a stable key** so it does not
   perturb the existing stream.
5. **If it generates content, it must pass the validators** or bring one.
6. Mirror to `pkg/src/`, build.
7. **Boot the bundle headless.** Compiling is not booting.
8. Add checks to `pkg/tools/verify.mjs`. Drive through the input layer, on a
   fixed timestep, like a person.
9. Run the full suite. Green, or it does not ship.
10. Screenshot at 390x844 and 420x300, and look at the images.
11. Version bump, CHANGELOG, commit to the repo folder, project note.
