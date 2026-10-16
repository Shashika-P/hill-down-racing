# Changelog

## 0.17.0 — the hazard-clarity pass

**Portrait camera fix (found while measuring, shipped in 0.17.0).** On any screen narrower than about square, the side-view grade camera put the car off-screen (NDC x -1.7 to -2.0 on 390x844, 412x915 and 360x640). Android is locked to portrait, so the main play view was affected. Below aspect ~1.1 the camera now blends to a rear three-quarter chase (`CAM_PORT` in `game.js`): the car sits at NDC x -0.3 to -0.7 at every aspect from 0.4 to 2.3, camera height follows the terrain so a descent's hillside does not cover the lens, and landscape is unchanged. New check: the car stays on screen at eight viewport sizes (now 181 checks). Needs a look on a real device.

Makes what each hazard wants visible, and fixes two small things found on the way.
181 checks (171 + ramp catch + 5 verb strip + 3 brake), 0 failures.

### Verb strip (new)
One verb at a time, icon plus one word, for the most urgent hazard on the grades:
**BRAKE** (rockfall, amber), **LAUNCH** (chasm, amber), **RELEASE** (crest, teal).
Each kind shows for its first 3 encounters then fades; dying to a rockfall or a
chasm brings that verb back. Counts are in their own localStorage key, outside
the synced save (no schema change). The rockfall tutorial now reads "BRAKE (or BOOST)".

### Why BRAKE, not EASE (`tools/measure-hazards.mjs`)
A boulder's fall time is fixed at arming from the throttle/brake state then, so
holding your inputs lands it on you. Measured over 11 fallers x 3 entry momenta:
hold 6/33 escapes, ease 10/33, push 6/33, brake 25/33 (23 within 0.6 s, 17 within
1.0 s, 10 within 1.4 s), boost 33/33 at any delay. Lengthening the warning alone
breaks hold-dies: at a 3.0 s lead hold survives 24/33 because of the 2.8 s
fall-time clamp. Engine seize has no heat meter: it is the damage meter reaching 0,
mostly 13-point rough landings, 8 of 12 hits within 10 m of a crest.

### Brake bite (rockfall fairness)
Found by measuring the rockfall answer, not by playtest: a brake pressed within 0.6 s of
the warning failed about 1 time in 4. Braking only removed momentum, and speed is capped at
42 m/s, so above the cap (fast cars, steep descents) the brake changed nothing for over a
second, and a steep descent (grade -0.3 to -0.4) cancelled most of it. It failed the
fastest players most. Now a ground brake also trims speed directly (`brakeBite` 0.35, on the
ground only; in the air the pedal rotates the car, so jumps are unchanged), and the boulder's
timing model uses the same rule plus the engine's redline, boost pads and rocks on the road (it used to ignore all three, so a car that hit a pad arrived early and a car that hit a rock arrived late, and holding survived by luck). Rockfall sweep, 11 fallers x 3 entry
momenta, brake within 0.3 s: 27/33 -> 33/33 escapes; within 0.6 s: 26 -> 32; at 1.4 s: 18 -> 26.
Three new checks (brake at 0.3 s always escapes, at 0.6 s >= 90%, brake trims speed on the
ground and not in the air); the two rockfall checks fail with `brakeBite` = 0.
Known and not fixed: holding still survives 12 of 33 in the sweep (18 before the model fix). Most of the
remainder is the test setup arming the boulder on the first tick of a run; a few are unmodelled effects
(e.g. crest hops), so "doing nothing cannot work" is close but not exact.

### Fixes
- Ramp launches had the same `!S.air` gate the chasm kicker had: a car in a low crest
  hop over a ramp skipped the launch. Now caught under 2 m (shared constant
  `HOP_CATCH_H`), one launch per pass. New check sweeps every ramp at momentum 200-500
  and fails on the old code.
- Boost button 72 -> 62 px on portrait phones, 58 -> 52 px on short landscape.

## 0.16.0 — the journey pass and the platform layer

App open to app close, plus the seam the Android shell plugs into.
171 checks (130 + 10 journey + 25 save/sync logic + 6 in-page bridge), 0 failures.

### Journey (web)
- Splash covers first-frame load; fonts are bundled and inlined (no network at launch, so Data Safety stays "no data collected by the web layer").
- Frame errors no longer freeze the game: the loop keeps running, and three failures in five seconds show a recovery card. WebGL context loss is handled the same way.
- Backgrounding pauses audio and the run; an interrupted run is checkpointed and its coins are paid once on next launch (`commitRun`, `checkpointRun`, `recoverCheckpoint`).
- Tuner and skill row are dev-only (`?dev=1`).

### Platform layer
- `src/platform.js`: one native door, `HDNative.call(method, json)`, protocol v1, capability negotiation, never rejects, 8 s timeouts, `unsupported` off-device.
- `src/savesync.js`: save schema v2, migration, field-by-field merge (max for bests, lead save for coins and consumables, union for owned items), refuses saves from newer builds.
- `src/cloudsync.js`: pull, merge, push-only-if-changed state machine with debounce; injected clock and transport, so it is tested in Node.
- HUD chips: cloud backup status and "UPDATE · N DAYS LEFT". Review prompt at most once per 60 days, on a new best after 6 runs.

### Not in this version
The Kotlin side (update, Play Games, review handlers) is Part 3 and cannot be compiled or tested here.

## 0.15.1 — the chasm fix

A fairness bug in the side view, found while measuring why first-time players
"just go randomly" there. 130 checks (129 + 1 new), 0 failures.

### The bug

The chasm kicker launched the car only if it was on the ground
(`!S.air`) inside a 6 m window. An **unkissed crest launches the car**
(`clamp(speed × 0.2, 2, 9)` upward), and green's 721 m chasm has its kicker only
11 m past a crest. A fast car's hop is longer than 11 m, so it was still in the
air over the kicker, skipped the launch and dropped into the gap.

A sweep of entry momentum 200–500 into every chasm on all three routes found:

| chasm | fell at (before) |
|---|---|
| green 721 m | 440, 500 |
| green 2,712 m | 200 |
| drop 752 m | 200 |
| drop 1,753 m | 500 |
| wall 1,728 m | 200 |

After: no failures at any momentum from 200 to 500.

Why it mattered: a Crest Kiss multiplies momentum ×1.35, and a kiss on the
crest before a chasm raises the odds of falling into it, so the skill the game
teaches could be the thing that killed you. In a real run, a bot that kissed
crests died in the 721 m gap at 716 m while the plain hold-throttle bot cleared
it; with the fix the same bot clears it, lands 4 kisses and reaches the next
hazard. The chasm validator could not see this: it proves the launch clears the
gap at the slowest legal momentum, not that the launch happens at all.

### The fix

The kicker also catches a car that is in a hop close to the road (airborne and
under 2 m). It adds no random draws, so every existing route is unchanged, and
it only ever adds clearance. A hop that has flown high is still not caught.
The launched car is treated as a real jump (`microAir` cleared), so it lands
under the normal landing rules.

### Diagnosis notes

- The first theory (releasing the throttle for a kiss ruined the run-up) was
  tested and rejected: a bot that held the throttle through the run-up still fell.
- The second (whoop-strip micro-hops) was a partial fix that changed nothing;
  the trace showed `microAir` false in every row. The hop is the crest hop.
- Two chasms falling at momentum 200 had first been read as "needs speed", which
  was an assumption; they were the same bug.

### Measurement that led here (for the record)

Bots on the side-view sections, hazards live, flat sections immune (the bots do
not steer): plain hold-throttle died to a rockfall on green (1,794 m) and wall
(684 m) and to an engine seizure on drop (1,722 m), so holding the throttle is
not safe. Crest Kiss opportunities in the first 3,000 m: green 6 (five within
70 m), drop 9, wall 0; none on climbs. One seeded run per cell, crude bots.

### Check (1 new)

Every chasm launches a car at any momentum from 200 to 500, on all three routes.

### Not done

The boost button shrink (about 62 px portrait, 52 px short landscape) and the
what's-coming hazard strip are still open.

## 0.15.0 — the game feel pass

The systems were already strong; the gaps were in whether the player could
*feel* them. This pass makes three existing decisions audible, visible and
pressable, and takes two seconds of dead air out of the restart loop. It adds
no new mechanic, so nothing on the design spine or the do-not-build list is
touched. 129 checks (118 + 11 new), 0 failures.

### The Till — chain ladder and the Gate bank

- **Every chain link now plays a note.** From the second link, each link plays
  the next degree of a five-note pentatonic scale rooted on the biome's own
  bass note, so a long chain is a melody that climbs and never clashes with the
  music bed. Before, the only sound was a chime on every *fifth* link, at
  `660 × 1.16ⁿ` — an exponential curve that belongs to no scale. The player
  could not hear the chain growing, which is the thing the score is built on.
  A lone link stays silent; feedback is contingent on a chain existing.
- **The bank scales with the stake.** The Gate used to ring one fixed chime
  whether you banked 3 links or 20. It now plays a count-up along the same
  ladder (up to 8 notes) and a top note, with a sub-octave bed under long
  chains, a gold flash, sparks, and a hit-stop of `0.04 + 0.005 × links`
  seconds capped at 0.11. A two-link bank pays out but does not stop the
  frame. The Gate is a sealed 1.2 s, so the hit-stop costs no input.
- **Losing a chain falls instead of resolving.** A distinct falling two-note
  "deflate", not a smaller bank.

Bugs found on the way:

- **A retry could be covered by the previous crash's game-over card.** `die()`
  schedules the card 430 ms out, the unlock card 1.1 s out and the streak
  banner 0.9 s out, and retry is legal from 0.9 s, so a fast tap started run
  two underneath UI that then appeared over it. All three now check the player
  is still dead when they fire. Found because the boost-press check failed
  only inside the full suite; the first theory (this bug) was right about a
  real defect but not about that failure — the diagnostics I added named the
  garage overlay, left open by an earlier shop check, as the cover.
- `breakChain` called `audio.thud(0.5)` and `thud` ignored its argument, so a
  lost chain landed exactly as hard as a crash. `thud` now honours its weight.
- The first version of the ladder indexed the seven-entry `PENT` table, which
  runs past the octave for the arp. At the eighth link the pitch dropped from
  15 to 12 semitones and the melody stepped *backward*. Caught by the
  rising-pitch check on its first full run; the ladder has its own table that
  repeats every octave.

### Boost is a button

The boost was an 84 px pill in the corner whose label was a percentage. It was
tappable (`#boostWrap` has click and touchstart handlers) but read as a
readout, so a player who had not read a tutorial never found it. It is now a
72 px round button (58 px in short landscape frames, where 72 px clipped the
tutorial prompt at 420x300) that always says BOOST, shows the charge as a ring,
says TAP and pulses gold when ready, and shows the time left as the ring
drains while firing. Ready fires a haptic; firing plays the whoosh. Checked
through a real mouse click at the button's centre, and the check also asserts
what sits under that point.

### Crest Kiss has weight

A 0.14 s slow-motion window (simulation at 0.4×, timer on the real step so it
is the same length in sim-seconds at any frame rate; every term downstream
uses `damp`, so the smaller step is exact), a small shake, a haptic, and its
own bright two-note sparkle that climbs with the *kiss* streak. Previously it
borrowed the chain's chime, so the signature skill sounded like every other
event. It is reachable only on a success and crests are hundreds of metres
apart, so it cannot pile up into texture.

### Restart tempo

Measured, not assumed:

- **Crash to retry.** With a revive on offer, a tap did nothing for **2.6 s**,
  which made "start over" the slowest button in the game for exactly the
  players about to spend coins. The lock exists only so a panicked tap cannot
  skip the summary; it is now 1.4 s with a revive (the CONTINUE card is up at
  0.43 s) and still 0.9 s without.
- **Rest stop pull-in.** A fixed **2.2 s** of driving toward a shop the player
  may not want. Any tap or key after the first 0.45 s now jumps to the store,
  in the state the timer would have left it (momentum at its floor). The
  0.45 s guard stops the trigger moment skipping its own banner.

### Checks (11 new)

Ladder is in-scale and rising; a long bank outweighs a short one and the
hit-stop is capped; a two-link bank does not freeze; a lone link is silent and
a loss deflates rather than banks; the boost is round, thumb-sized, labelled,
and pressable through real input; the kiss opens its slow-motion beat and its
sound; the crash lock is bounded; a tap during the lock is ignored and one
after it restarts; the pull-in is inside budget and skippable; and a retry before the game-over
card lands is not covered by it. The audio module
now keeps a small log of what it played (even with sound off), because a check
cannot listen.

One harness lesson: the boost-press check passed alone and failed in the full
suite because an earlier check left the title overlay up, which swallows
pointer events. It now clears title, pause and the daily's welded boost first
and asserts what element is under the click.

### Not done, on purpose

Real-device frame rate and the on-device feel of the hit-stop and slow-mo are
unmeasured; both are one constant each (`0.11` cap, `0.14 s`, `0.4×`). The
post-run "best moment" line is the next candidate.

## 0.14.0 — the gameplay redesign

Five deep research passes — first-session retention, long-term retention,
game feel, skill/mastery/competition, and a mechanical teardown of the genre
leaders — then a rebuild of the core loop around what they said. 117 checks,
0 failures.

### The diagnosis

The build had excellent fairness engineering and a decent competitive shell.
What it did not have was a **carried, losable, elective** state the player
manages across a run. Momentum was a survival resource — you spent it so you
would not stall. It was never something you **risked in order to earn**. So
the question every deep score-attack game asks — ***bank or push?*** — never
got asked.

Every game in this genre that survived has one continuous, nameable tension:
Hill Climb's fuel clock, Alto's combo chain, Subway Surfers' mission-driven
detours, Sonic Dash's rings-as-HP. "Score-attack with a genre switch" is a
format description, not a tension. A mode switch is novelty, and novelty is a
first-session asset and a day-three liability.

### Momentum is now the multiplier

Score accrues **per metre at a rate set by how fast you are going**:
`flow += metres × (1 + M/250)`. A stalled car scores ×1; a car at the cap
scores ×4.

One line, and it ties the two halves of the game together. A climb is no
longer merely a survival cost — it is a **tax on your multiplier**. The flat
is where you rebuild it. Crest Kiss and Redline stop being flavour and become
how you refuse to pay the tax.

Distance is demoted to a stat. It is monotone in the speed ramp, which means
the ramp was doing the scoring rather than the player.

### The chain, and the Gate as the till

The old combo had three defects, each of which removed a decision:

1. **It multiplied momentum**, so it quietly helped you rather than being at
   risk. Nothing was at stake, so there was never a reason to stop.
2. **Its window was 2.4 seconds.** In Rush Hour the world moves three times
   faster at the far end, so a fixed *time* window silently made the chain
   easier exactly where the game was meant to be hardest.
3. **Nothing banked it.** Push-your-luck without a bank is not push-your-luck.

Now it multiplies **score**, decays over **165 m of road** (identical at 1×
and 3× — there is a check for it), and **banks at the Gate**. Value is
triangular, so the earliest links are worth the most and a long chain becomes
more valuable and more fragile at the same moment. A 5-chain pays ~190; a
20-chain pays ~4,700.

The last hundred metres before a Gate is now the best decision in the game.

### The fast line

A glowing ribbon down the centre of your lane. Holding it pays a continuous
bonus that scales with precision.

This solves a measured problem: at full ramp the sight rule **forces ~103 m
between obstacles**, so the fast mode was handing out *fewer* decisions than
the slow one. Adding obstacles is not available — fairness forbids it. So this
is a decision with no reaction requirement at all, only a precision one. It
consumes zero spacing budget, cannot violate the sight rule, and is worth most
exactly where the road is emptiest.

### Faults

A second, independent axis. A beginner gets something to improve at *before*
they can score, and a clean slow run becomes a legible achievement rather than
a bad one.

### Session one was over budget by nearly 4×

Working memory in learning mode holds about **three** items. Run one was
presenting eleven: two control schemes, the Gate, two resources, two modes,
coins, upgrades, consumables, a mid-run shop, a daily run.

The fix is not a better tutorial. A controlled study across **45,318 players
and three games** found no evidence that restricting player freedom helps in
any of them, and Zynga measured a **25% funnel improvement from deleting two
tutorial steps**.

So run one is now: drive, run, cross the Gate. Faults appear at run 1,
missions at 2, the garage and daily at 3 (the garage arrives with 150 free
coins, so first shop contact is a giving event), Rush Hour at 4, gear at 5,
rest stops at 6. One unlock card at a time, never a stack.

### Endowed progress everywhere

Every mission bar opens partly filled, with the goal inflated to match so the
real work is unchanged. The car-wash field study is the cleanest result in
this area: an 8-stamp blank card completed at **19%**, a 10-stamp card with 2
pre-stamped at **34%**, for identical effort.

### Missions are tiered by session length

Three active, one each from ~30 s, ~5 min and ~20 min brackets, so **every
session length closes at least one loop**. Two new cross-mode goals — bank at
N gates, bank N at a single gate — because those are the goals only this game
can ask, and they are why the Gate is a content engine rather than a genre
mashup.

### Feel

- **Swipes commit on threshold crossing, not on release.** This was the
  largest latency defect in the game and it was free: waiting for `touchend`
  added the whole remaining thumb gesture — 80 to 180 ms — to every lane
  change. There is now a redundant tap-thirds fallback too.
- **Input buffer** (100 ms), executed the instant the input becomes legal
  rather than at the end of the window.
- **Coyote time** (100 ms).
- **Landing grace.** A binary verdict struck at the exact contact instant
  reads as "the game is broken", not "I was bad" — most often for a player who
  was rotating the right way and ran out of frames. A landing is now judged on
  where the car was *going*: if the pedals were still closing the angle, up to
  0.055 rad of the rotation still in flight is credited. The window is
  unchanged for anyone who was not already correcting.

### Feedback is now contingent on success

The largest controlled result in this area (n=1,699): amplified effects
applied to *everything* **lowered** perceived competence by 0.43 SD and did
nothing for enjoyment or playtime. The same effects made contingent on success
raised competence by 0.45 and curiosity by 0.29 — and curiosity was the only
predictor of voluntary playtime. Effect *variety* was worth nothing.

So routine pops are rate-limited, small awards during a live chain are
suppressed (the chain counter already reports them), and **the pop column
moved off the centre line** — the proposed mechanism for the harm is occlusion
breaking the link between action and outcome, and in portrait the readable
column is barely 15° wide.

### The rating: consistency, not peak

Ranking on the best run ever, over procedurally generated content, does not
rank skill — it ranks luck tolerance and restart patience. That is what
happened to Spelunky's all-time board. The rating is now the **mean of your
last five runs**, so suiciding a bad run makes your number worse and every run
counts.

### The ghost now chases you

A randomised field experiment (n=3,762, 188 leaderboards) found that being on
a leaderboard by itself had **no significant effect**; that the gap to the
competitor **below** you mattered **4–6× more** than the gap to the one above;
and that distance to first place was negligible. So the ghost is framed as
something catching up, not something to chase.

### The daily is shareable

A spoiler-free gate-by-gate glyph line plus score. Wordle's entire
distribution engine was a text grid, and it works for the same reason here:
everyone played the same seed, so a result is a claim others can measure
themselves against. It is the cheapest user acquisition a game with no
marketing budget has.

### Accessibility

The bargain-drink wobble — full-screen distortion, the highest cybersickness
trigger in the build — now scales with the motion slider, does not run at all
at 0%, and is disabled outright under `prefers-reduced-motion`. It also now
**expires**: it was set and never counted down, so one bad drink wobbled the
rest of the session.

### A fairness bug the tests were hiding

`a rockfall is beaten by changing speed` was 50/50 flaky, and chasing it found
two real things.

The test was rAF-driven, so how hard the car braked depended on how busy the
machine was — 47 frames of warning on one run, 50 on the next, and the
difference between minM 32 and minM 30 was the difference between living and
stalling. That is the sixth instance of the harness lying for exactly the
reason its own header documents.

Worse, it braked by writing `S.throttle`/`S.brake` directly, which
`updateGrade` recomputes from the pedal state every step — so it was measuring
a car **nobody was driving**. And it stood on the brake for the entire 2.4 s
warning, which on a 21% climb is not a dodge, it is a full stop: the engine
makes 17.6 of push against 31.5 of gravity there, so a climb is momentum you
spend, not momentum you can rebuild.

Measured across all three fallers, a **0.4 s brake tap** clears every one of
them with room to spare, on climbs and descents alike. The mechanic was
correct; the test was asking for something the mechanic never asked of a
player. It now drives through the pedals, on a fixed timestep, like a person.

### Test suite: 101 → 117

Sixteen new: momentum is the score multiplier; the chain pays convexly; an
unbanked chain is lost on a crash; the chain decays over road distance so the
ramp cannot soften it; crossing a gate banks it; the fast line pays for
precision and nothing for sloppiness; run one shows the core loop and nothing
else; everything is unlocked by run eight; every mission bar opens partly
filled; missions are drawn one per session-length tier; an early input is
buffered and fires when it becomes legal; coyote time works and only for its
window; a landing you were still correcting is credited and one you were not
is not; a swipe commits on threshold crossing rather than release; faults are
counted and categorised; the rating is the mean of the last five; and the
daily produces a shareable spoiler-free grid.

**117 passed, 0 failed**, across all three routes and both rulesets.

### Deliberately not built

- **Dynamic difficulty adjustment.** The evidence is weak — the one clean
  five-arm comparison found no experience differences — and it is structurally
  incompatible with a comparable score. If the game eased off because you were
  struggling, your number is not my number.
- **Real-time PvP.** Three independent failures in this exact genre: Hill
  Climb Racing 3 (8+ months in soft launch, no global date), Sonic Forces
  Speed Battle (200M downloads, ~$5M), Sonic Rumble Party ($228K in ten days,
  division downsized).
- **A "you were SO close" beat on the death screen.** The only counterbalanced
  experiment on near-misses in a video game found no effect at all on the urge
  to continue, and significantly *more* frustration than a narrow win. The
  screen names what the run cost you instead.

## 0.13.0 — the rest stop becomes a shop you walk into

### A room, not a menu
The forecourt sold five things off a list. It now sells them off a shelf. The
camera leaves the road entirely and dollies down the aisle of a real interior:
checker floor, strip-lit ceiling, a window onto the forecourt you just pulled
into, a shelving run, a fridge run, a counter with an attendant behind it, and
a coffee machine by the door.

Each purchasable is a physical object on a lit end-cap plinth — a red jerry
can, a toolbox with a white cross, a cyan energy can, a dented olive bargain
can, and a cream envelope with a gold question mark. You buy by tapping the
object's price tag, and the duplicate list underneath is gone: the tags **are**
the menu, and keeping both cost half the screen — the half the shop was in.

### Three rebuilds, one recurring cause
The room started 15 x 13 and showed a two-metre slice of itself. The goods
started on the side walls and sat outside the frame. Both are the same lesson
this project keeps re-learning: **portrait gives you about +/-14 degrees of
horizontal view.** `fov` is vertical, and a 0.46 aspect throws most of it away.

The fixes that worked, and are now the house rules: build to the frame (the
room is a 9.2 x 19 corridor, so its length runs *into* the screen where there
is depth to spare rather than across it where there is none); put subjects on
the centre line at depth; and use bottom sheets so a cinematic keeps the top of
the screen.

### Price tags that fit any screen
The labels are HTML chips projected from the goods' world positions each frame
— crisp at any size, free of a texture per string, and translatable, which
canvas text is not. They are also buttons, because they already look like one.

The first version sorted them by height and pushed overlapping ones downward.
That is correct at every point of the camera move and on every aspect ratio,
and it was still wrong: on a 300px-tall viewport five full cards need 280px of
it, so "push down until they fit" quietly pushed the top two off the screen.

Size is now chosen *before* position. The layout tries the full card, then a
one-line card with the blurb dropped, then closes the gaps, then eats the
margins — taking the first option that provably fits the available band. Every
branch ends with a column that fits, so the de-collision pass can never push
anything out of frame. Heights are **measured**, not assumed, because the fonts
are rem-based and the player's text-size setting moves them; the measurement is
cached per viewport so it costs one forced layout on resize rather than one per
frame.

### Bugs found on the way
`scene.fog = null` inside the store crashed the whole update loop — the biome
blender reads `scene.fog.color` every frame. The store's materials already set
`fog: false` per material, so the global was never needed. A one-line
"optimisation" that removed a frame-loop invariant, which is the shape of
failure worth watching for.

### Test suite: 101 checks
Four new, covering the room: the store is a room the camera enters with every
good built; every price tag is on screen and none overlap (run at a deliberately
cruel 420 x 300, which is what caught the layout bug); the room is unlit and
fog-free *and* the scene fog survives it; tapping a price tag buys the thing off
the shelf.

101 passed, 0 failed, across all three routes and both rulesets.

## 0.12.0 — rest stops, and an economy that survives contact with arithmetic

### First, the economy was measured
The cost curve had never been checked against actual income. Measured yields:
a first run pays about **34 coins**, a competent one **110**, a long one **600**.
The cheapest upgrade was 220.

So a new player finished their **first session unable to buy anything** — and a
shop you cannot use is a shop you never learn exists, which the FTUE research
is unambiguous about. The first tier of every track is now 100–140, cheap
enough to land in session one, with the curve steepening hard afterwards. A
full build of one car is still ~18k, about a hundred good runs, which is the
long tail it should be.

Consumables were similarly wrong at 280–340: nine runs for one pack made them
something you hoard rather than something you use, and gear you never spend
teaches nothing. Now 150–190, so a competent run buys a pack.

### Rest stops
A pit stop every fifth gate, and the second half of the economy. The shop
before a run is where you plan; the rest stop mid-run is where you gamble —
because it spends coins you have **already earned this run and might still
lose**, which is a genuinely different decision from spending from the bank.

The car pulls in on its own. A stop whose *entry* is a skill test is not a
break, and missing the turn would be the most annoying possible way to lose a
repair.

On the forecourt: **fuel** (60), **repair** (120, and it does not appear at all
in a ruleset with no damage), **energy drink** (45) to clear neglect, the
**bargain bin drink** (10) which clears it for a tenth of the price and costs
you your composure, and the **mystery passcode** (480).

### Neglect, not a fatigue gauge
As agreed: momentum and condition work as a pair because they move in opposite
directions, and a third slow-draining bar behaves exactly like condition — it
would only add something to read. So driving past a rest stop does not fill a
meter. It applies a stacking debuff to the meters that already exist: −7%
steering per stack, and +22% damage taken in the ruleset that has damage.

Capped at four stacks, and a fully neglected car still keeps 72% of its
steering — for the same reason damage never touches the brake. A handicap the
player cannot drive out of is not a handicap, it is a delayed loss.

### The bargain drink
Renamed from the original idea, and the mechanic is intact: a slow sway on the
whole scene, a shifting colour cast, the car wandering off its line, and lazy
steering for twenty-six seconds. Alcohol and vomiting would force a mature
rating on both stores; expired energy drink does the identical job for free.

**Deliberately not inverted controls.** Inverted steering is a punishment the
player cannot read, and it turns the joke into a wall. Drift and lag are funny
*and* survivable.

### The passcode
A one-shot token bought at the forecourt. On the ground it calls down a ship
and a tractor beam: your lane is lifted clear for 100 m and you get a
slipstream through it. The other payoffs the design calls for — the truck
container, the mountain drill, the hyper-boosted loop — sit on top of the same
mechanism now that it exists.

### Test suite: 97 checks
Ten new: the car pulls onto the shoulder by itself and the menu opens; every
forecourt item costs coins and does something; an empty wallet buys nothing;
neglect degrades handling and resistance and caps; a fully neglected car keeps
most of its steering; stopping costs nothing while driving past costs neglect;
leaving rejoins whatever the road is doing; the bargain drink clears neglect
and costs composure; a passcode lifts the lane and is consumed; a passcode you
do not own does nothing.

### A UI lesson worth recording
The rest menu started as a centred full-screen overlay and the gas station was
never visible behind it. The reason is measurable: a phone in portrait has
about **±14° of horizontal field of view** — `fov` is vertical and a 0.46
aspect throws most of it away — so the car and a forecourt beside it cannot
share a frame unless the frame is most of the screen. The first attempt put the
canopy at NDC x = 1.06, four percent off the right edge.

The fix was not camera tuning. It was making the menu a **bottom sheet**, so
the cinematic keeps the top of the screen and the menu takes the bottom.

## 0.11.0 — the flight
The pacing break, plus the other half of a problem the last release exposed.

### Why this one, and why now
0.10.0 ended with an honest worry: at full ramp, fairness *forces* long gaps —
the sight rule alone needs 103 m between decisions, about 1.1 seconds of
thinking time at 330 km/h. That is correct and non-negotiable, but it means the
fast mode hands out FEWER decisions than the slow one. Left alone, Rush Hour
would end up emptier than Survival Drive, which is exactly backwards.

The flight is the right answer to that, because a wide-open swooping section is
precisely what should occupy a stretch where the ground could not legally give
you obstacles anyway. It turns the constraint into the feature.

### The flight, as a mode rather than a segment type
A new segment type would have meant new terrain, new road geometry, new height
functions and a new set of fairness validators — for a phase lasting nineteen
seconds. Instead the car simply leaves the road. The route keeps generating
underneath exactly as before, and the flight is a different set of rules about
where the car may be. Landing is then just descending back to y = 0 on a road
that never stopped existing.

- Launches sit on long flats, roughly one per five segments.
- **1.9x speed, rising toward 3x** the deeper you already are, so the flight
  reads as an escalation rather than a rest stop that slows the game down.
- Nineteen seconds, about a kilometre of route. A constant gentle sink means
  neutral thumb is a slow descent — without it, holding a height is not a
  decision and the phase becomes a cutscene you watch.
- Coin rings across the full altitude band, and drifting drones.
- **Air hazards are never fatal, in either ruleset.** A break that can end your
  Rush Hour run is not a break; it is the same anxiety in a different costume.
  They cost momentum and your combo, which is enough to make the corridor worth
  reading without turning the palate cleanser into another exam.

### And the other half: the ramp buys difficulty
Since it cannot buy frequency. `tierFor` now adds a difficulty tier per unit of
ramp, so a high-speed track asks harder questions rather than more of them.

### Three bugs the flight found
- **Gates interrupted it.** A gate is a ground transition; firing one mid-air
  yanked the player out of the sky and dropped them onto a climb with no
  momentum, which promptly stalled and seized. Gates crossed while aloft are
  skipped, and the biome still follows the ground so you do not land in the
  wrong light.
- **It landed in flat mode wherever it landed.** Nineteen seconds at 2x is a
  kilometre, so you do not come down where you took off — frequently you come
  down on a climb. Landing now rejoins whatever the road is actually doing, with
  enough momentum to be driving, since the flight neither earned nor spent any.
- **The ground ramp overwrote the flight multiplier** every tick, because the
  ramp is recomputed after the mode dispatch.

### And one that was purely visual
The glider rendered as a solid slab laid across the car. The flight camera
looks DOWN, so a wing's plan area is what the player sees — not its edge — and
two 4.4 x 0.95 panels meeting in the middle read as one table. Short chord,
real sweep and dihedral, a bright leading edge doing the reading, and a visible
gap over the fuselage: wings are recognisable by the SPACE between them as much
as by their shape.

### HUD
Altitude on the right where the thumb is, the clock and ring count below the
momentum panel, everything else dimmed. In the air there is no momentum
decision, no condition decision and no lane — there is one axis, and the HUD
should say so. Ground control hints are suppressed; a one-time flight hint
replaces them.

### Test suite: 87 checks
Nine new: every route offers flights and every launch is on a long flat; the
flight launches, climbs and lands without ending the run; it rejoins whatever
the road is doing where it lands; gates do not interrupt it; it runs faster
than the ground; air content stays inside the corridor the player can reach;
ring spacing scales with flight speed; an air hazard costs momentum but never
ends the run even in Rush Hour; and the ramp buys difficulty.

### Still deferred
The roller coaster, the rest area, highway traffic and the passcode
set-pieces. The flight established the pattern all of them will follow — a mode
layered over the existing route rather than a new kind of terrain — so each is
now a much smaller job than it was.

## 0.10.0 — two games, and the fairness math that makes the fast one possible
The mode split, and the work underneath it that nobody sees.

### Two rulesets
- **RUSH HOUR** — speed climbs continuously toward 3x, condition is off,
  any contact is fatal. Pure reflex.
- **SURVIVAL DRIVE** — speed capped, the car wears out, a clip costs a fifth
  of it. Tactical.

Switching **rebuilds the world**, because these are not the same track with
different rules on top. Rush Hour's obstacle spacing is derived from a speed
Survival Drive never reaches, so they are genuinely different tracks. Bests are
kept per ruleset: a Rush Hour distance and a Survival one measure different
things and must never share a number.

The ramp multiplies how fast the WORLD moves past you, deliberately not how
momentum behaves. Drag, gravity and engine keep working on the raw
momentum-speed, so the economy learned in one mode is still the economy in the
other — the track simply arrives faster. Scaling the momentum equation instead
would have made every tuned constant in this file wrong at 3x.

### The fairness math, re-derived
Every guarantee in this codebase is derived from the fastest the world can
legally move. Ramping speed without re-deriving them turns the sight rule into
a lie at exactly the moment the game gets exciting. So spacing is now the max
of three requirements, all speed-scaled:

1. **Reaction** — `1.6 x speed x 0.55 s`, as before.
2. **Landing room** — the jump arc is a fixed **0.74 seconds**, which is 23 m
   of track at base speed and **81 m at full ramp**. A gap that ignores this
   lets the generator put a barrier and a block close enough that you clear the
   first and land on the second, with no input that could have saved you.
3. **Crossing room** — how far you travel while steering across the road.
   Logarithmic in distance, because steering is exponential damping.

At full ramp that produces ~103 m between decisions versus 29 m at the start,
which is why a 3x track reads as long sweeping stretches rather than the same
track played at double time.

**Patterns now stretch.** Their internal offsets — 36 m between slalom blocks,
46 m across a funnel — were chosen for a car doing 30 m/s. At 3x they describe
a wall. Every pattern takes a stretch factor now, so the shapes stay identical
and the road between them grows. This alone fixed 42 sight-rule violations
across the three Rush Hour routes.

**Rest beats are measured in seconds, not metres**, or a 3x track hands the
player a breather that lasts under two of them.

### A new validator: death traps
The sight rule proves you can SEE the next obstacle in time. It does not prove
you can GET PAST it, and at 3x those are very different claims.

`validateReach` walks the whole route as a reachability graph: cluster A blocks
lanes 0 and 1, cluster B blocks 1 and 2 — is there enough road between them to
cross from a lane that survives A to one that survives B? Every individual
pattern can be fair while the sequence is not, and no input the player could
have made would have saved them.

It found real traps on every route on the first run. All three routes in both
rulesets now report zero.

### Two validator bugs it found in itself
- **Drifters are a timing problem, not a wall.** The first version counted a
  drifter's whole sweep as blocked, which reported death traps on perfectly
  fair track — six clusters per route. A drifter is one car wide and visible;
  at the moment you arrive it occupies exactly one lane, and reading which is
  the challenge it exists to pose. Two drifters sweeping the same stretch *can*
  seal it, and that case still fails.
- **Clustering must be a window in TIME, not in metres.** Two obstacles 17 m
  apart are half a second at base speed and an eighth of a second at 3x. A
  fixed 14 m window split a single pinch pattern into two decision points and
  reported a violation on track that reads, correctly, as one obstacle.

### Fixed: one chasm in five was a coin flip
Mid-air pedal authority was clamped against **level**, but on a steep descent
level *is* badly rotated relative to the hill. The clamp now targets the slope
at the **actual predicted landing point**, so the pedals can always reach a
survivable attitude on any terrain.

And the clamp is now a hard stop rather than a torque cut: killing the torque
still left angular velocity carrying the car past the limit for another half
second, which is enough to turn a survivable landing into a fatal one. That was
the last chasm failing, and it had been failing intermittently in a way that
looked like tuning rather than a bug.

### Also
- Missions that ask you to protect a meter the current ruleset does not have
  are filtered out, and re-rolled on a mode switch. A mission for a meter that
  does not exist is not hard, it is broken.
- Rush Hour swaps the condition bar for a speed multiplier readout.

### Test suite: 78 checks
Twelve new: the sight rule holds in both rulesets on all three routes; no
unreachable obstacle sequence anywhere; Rush Hour generates measurably longer
stretches than Survival; spacing scales with the ramp; a jump-forcing pattern
always gets room to land; Rush Hour has no condition and no clips; Survival
keeps both; only Rush ramps; the ramp multiplies world speed with distance.

One test was itself wrong and is now fixed: the rockfall reaction test braked
14 units *per frame*, which at 120 Hz is roughly twenty times what the brake can
physically apply, and now shoves the car below the stall threshold on a climb.

### Still deferred
The flying stage, the roller coaster, the rest area and the passcode
set-pieces. The base track generation now provably survives 3x without
generating unavoidable deaths, which was the precondition for building any of
them.

## 0.9.0 — coins finally mean something
Coins were a number that bought two cars and then had nothing left to do. An
idle currency is worse than no currency: it teaches the player to ignore every
coin on the road. This release gives them somewhere to go.

### Three upgrade tracks, per vehicle
Each track is tied to a **different** part of the game, so what you buy is a
statement about how you drive:

| | what it does | who it's for |
|---|---|---|
| **ENGINE** | power everywhere, torque on climbs | the player who runs THE WALL |
| **SUSPENSION** | snappier lanes, a wider perfect-landing window | the player who lives on the flat |
| **CHASSIS** | more condition, less damage taken | the player who wants distance |

Five levels each, escalating costs. **Upgrades belong to the vehicle, not the
account**, so a second car is not automatically better than a fully-built
first one — that keeps the garage a choice rather than a ladder.

All of it is deliberately modest: five levels of everything is a 30–40% swing.
The fairness validators are derived from the *base* car, so a validated climb
has to stay winnable in a stock vehicle.

### The boost pack levels
Five tiers, 3.4 s to 5.6 s. Account-wide rather than per-vehicle, because it is
the one purchase that should never feel wasted when you switch cars — and
because a cheap, universally useful first purchase is what teaches someone that
coins are worth collecting at all.

### Three consumables, not seven
Each one answers a **different question the player is asking in the moment**,
which is the test for whether an item earns a button:

- **MORTAR** — *"that one, specifically, needs to not be there."* Tap destroys
  the next obstacle in your lane; double-tap spends three shells and levels
  100 m of it. It does **not** auto-target the biggest threat: it clears your
  own lane, so aiming it is a decision about which lane you intend to be in.
  The item asks a question rather than answering one.
- **SPRING** — *"I cannot solve this line, get me out."* Launches you clean
  over everything for about 60 m, with two seconds of immunity, because a
  panic button that gets you killed anyway is not a panic button.
- **MAGNET** — *"I am safe, let me cash in."* Ten seconds of pulling every coin
  toward you. It *drags* them visibly rather than teleporting them, so you can
  see the thing you paid for doing its job.

**On the double-tap:** the spec called for a two-second hold on the barrage.
That would put the player's own thumb over the road at 90 km/h, which is a
strange thing to ask of someone you have just told to watch for obstacles.
Double-tap at a 260 ms window does the same job and keeps the screen clear.

### A rotating daily deal
One item at a third off, replaced at UTC midnight, chosen by the same seeded
hash as the daily run. It is the shop's reason to be opened on a day when the
player was not otherwise going to buy anything.

### Coins you can actually earn
End-of-run payout is now pickups **plus** a slice of the score. Without the
second term a careful player who drives well but takes the safe lane earns
almost nothing — and the economy stops rewarding the thing the game is about.

### UI
A quick-inventory bar bottom-left showing each item and its count, thumb-
reachable without covering the road; an item at zero greys out rather than
disappearing, because a slot that vanishes is a slot the player forgets they
own. The garage became a four-tab shop (GEAR / UPGRADES / VEHICLES / ROUTES)
with the deal banner across the top. Two new missions teach the gear exists.

### Also
- Condition thresholds now normalise against the vehicle's own ceiling, so a
  chassis upgrade raises max condition without the upgraded car permanently
  reading as damaged.
- The tutorial hint moved clear of the gear bar. A transient hint must never
  sit on top of a live button.

### Test suite: 59 checks
New: upgrades change engine, steering, condition, armour and the landing
window; costs escalate; gear costs coins and arrives in a pack; upgrades belong
to the vehicle and not the account; boost tiers rise; the daily deal is stable
within a day, rotates over 40 days, and is genuinely cheaper; a shell removes
exactly one obstacle from your lane and costs one; the barrage clears the lane
and costs three; an empty rack refuses to fire; a spring launches and grants
immunity; the magnet visibly drags coins.

### What was deliberately deferred
The flying stage, the roller coaster, the rest area with driver fatigue, the
highway traffic mode and the passcode set-pieces. Each is a new camera, new
physics and new content generation. They sit on top of this layer, not beside
it — every one of them needs somewhere for coins to go, and now there is one.

## 0.8.0 — 120 Hz, a reason to come back tomorrow, and an Android shell
Two research passes drove this release, and both changed the plan.

**The first found a correctness bug, not an optimisation.** Every damping term
in the game was `lerp(a, b, dt * k)` — smoothing applied once per frame. On a
120 Hz phone that runs twice as often as at 60, so the camera, the lane change
and the pitch settle were all literally faster on a better screen. The car
handled differently depending on the panel.

**The second found that racing's weak point is D7, not D1.** Racing's median
D7 retention is 2.86% (GameAnalytics, 2024 data) — near the bottom of every
genre — despite racing players logging *more* minutes per day than casual or
arcade players. The genre's problem is not session quality. It is that there is
no reason to open the app tomorrow.

### Frame rate: a fixed simulation step
Gameplay now advances in exact 1/120 s ticks with an accumulator; the renderer
draws whenever it can. One tick per frame at 120 Hz, two at 60, four at 30 —
the same simulated time per wall-clock second on every device. Clamped frame
time and a six-step ceiling stop the spiral of death, and a returning tab has
its enormous first `dt` discarded rather than simulated.

All damping converted to `1 - exp(-k*dt)`, which converges to the same place in
the same wall time however the frame is sliced. Per-frame particle *chances*
became per-second *rates*, which otherwise would have doubled at 120 Hz.

The game measures the refresh rate it actually gets. There is no web API that
reports it, and asking Android for 120 is not the same as receiving it.

### Performance
- **Budget by pixels, not by devicePixelRatio.** A DPR-3 phone on a 1080x2400
  panel is a 23-megapixel back buffer, and fill rate is quadratic. The game now
  targets ~2.2 MPix and derives the ratio from the window.
- **Adaptive resolution before adaptive effects.** A 12% resolution drop is
  nearly invisible in motion; losing shadows is not. Measured against the
  device's own refresh rate, with hysteresis and a settle counter so it cannot
  oscillate between two states.
- **The lowest tier bypasses the post chain entirely** and tone-maps in the
  renderer. On a tile-based mobile GPU every full-screen pass drags the frame
  out of on-chip tile memory and back — the one thing those GPUs exist to
  avoid — while hardware MSAA in the default framebuffer is nearly free.

### Game feel
- **Screen shake is now trauma-based, and applied as trauma SQUARED**
  (Eiserloh, GDC 2016). Trauma 0.3 gives ~9% shake, 0.9 gives ~81%, so the
  constant drizzle of small events stops turning the camera to mush and a real
  crash still lands. It is rotational rather than positional — translating a 3D
  camera reads as the world sliding — and driven by smooth deterministic noise
  rather than `Math.random()`, so it shudders instead of buzzing and can be
  reproduced on a ghost replay.
- **Camera kick**: a directional impulse away from whatever hit you, separate
  from shake. Shake says something happened; kick says it happened *there*.
- **Hit-stop shortened to 45–90 ms.** Capcom shipped 5–8 frames on beat-'em-ups,
  but freezing a vehicle at speed reads as a hitch rather than a hit.
- **Feedback rate limiting.** Past about five discrete pings a second the brain
  stops reading them as events, so a run of near misses now reads as a rhythm.

### Motion accessibility
One **Motion Effects** slider scales shake, camera kick, FOV kick and speed
lines together — the four things that cause cybersickness. Particle streaks and
audio pitch are deliberately left alone, because they are the speed cues that
*don't* make people ill. It defaults to off when the OS reports
`prefers-reduced-motion`. Because shake is trauma-squared, 50% on the slider
already cuts perceived shake to about a quarter.

Up to a third of players are affected by motion sickness. This is not a nicety.

### The daily run
Everyone gets the same route, the same vehicle and the same modifier, derived
from the UTC date. **One attempt.** Five modifiers rotate: damage doubled, boost
welded shut, reduced engine power, half starting condition, sluggish steering.

No timer, no energy, nothing to buy. The scarcity creates real stakes and the
shared seed makes the score comparable — which is what turns a solo number into
a conversation. Tomorrow is a different puzzle, not the same grind.

### The ghost
Your own best run on each route, stored as distance sampled every 250 ms, drawn
as a light gate on the road with a live +/- metre delta. A score at the end
tells you whether you did better; a live delta tells you *where*, which is the
thing that teaches. About 600 floats for a 4 km run — no server, no account.

It is your past self on purpose. A stranger's ghost can be demoralising; your
own sits exactly at the edge of your ability, because it *was* your ability.

### The streak
Duolingo's data: streaks roughly double daily retention, and the thing that
keeps them from being a punishment is the **streak freeze**. Two to start, one
more every seven days, spent silently. A missed day costs a token, not the
habit.

### Colour: protected hues, and value over hue
Every lethal object now shares one near-black body value and one amber warning
band. The reason is specific: one of the three biomes *is* red-orange, so a red
obstacle is invisible in the canyon. The three biome grounds differ in hue but
are all mid-value, and nothing else in the world is this dark — so value
contrast survives a biome change where hue does not. It is also the version
that survives a colour-blind viewer.

The full scheme, each colour meaning exactly one thing and never used as
scenery: **dark + amber** ends your run, **cyan** helps you, **gold** is
collectable, **green** repairs, and **red is reserved for damage happening to
you** — flashes and gauges only, so it never competes with itself.

### Android shell
A complete Flutter + native Android wrapper in `android/`, with `SETUP.md`.

The key decision: **the game does not run inside a Flutter widget.** Flutter's
texture-layer embedding copies every WebView frame into a texture that
Flutter's raster thread then composites, so the effective rate becomes
`min(WebView fps, Flutter fps)` plus a full-screen GPU copy per frame. Flutter
owns the shell; the game gets its own Activity with nothing between the WebView
and the display.

`GameActivity` handles the high-refresh request (`preferredDisplayModeId` at
the current resolution, `preferredRefreshRate`, and the Android 15 view-level
vote), keep-screen-on, immersive mode, assets over a real https origin via
`WebViewAssetLoader`, Back mapped to the pause menu, and proper
`onPause`/`pauseTimers`. `window.hdInfo()` reports the measured refresh rate,
pixel ratio, adaptive scale and draw calls.

### Fixed
- **The daily's vehicle picker indexed `VEHICLES[-1]`.** The FNV hash fills all
  32 bits, and `h >> 7` on a value above 2^31 comes back negative. Caught by the
  test that walks 60 consecutive days.

### Test suite
48 checks. New: damping converges identically however the frame is sliced; the
same simulated time gives the same result at 30 Hz and 120 Hz; the motion
slider scales everything and zero means zero; the daily is stable within a day
and varies between days across route, vehicle and modifier; it allows exactly
one attempt; the ghost loads and reports a live delta; the streak builds,
survives a missed day on a freeze, and resets when out of freezes.

## 0.7.0 — the car is a resource
The differentiator. Until now the vehicle was a camera position with a
collision box: it was either fine or it was dead. It now has **condition**, a
second resource that behaves in the opposite way to momentum, and that
difference is the whole design. Momentum is spent and re-earned every few
seconds — it is how you play a corner. Condition only ever falls, and only
comes back if you go and fetch it — it is how you play a *run*.

**A fast, careless 3 km now scores less than a careful 2.6 km.** Condition at
the finish is worth up to +50% of everything else you did, so the leaderboard
becomes a list of people who looked after their vehicle.

### Damage
- **A new middle band on flat collisions.** A square hit still ends the run —
  that has to stay absolute or nothing on the flat is frightening. But the
  outer 0.5 m of the collision box is now a **clip**: you caught the corner,
  and it costs a fifth of the car and most of your momentum instead of
  deleting the run. This is where "crashes slightly" lives, and it is what
  turns condition into something you manage rather than something you read.
- Rocks, rough landings, hard landings, bottoming out on whoops and smashing
  a speed wall all now cost condition. Smashing a wall being *both* a reward
  and a bill is deliberate.
- Damage never touches the brake, and barely touches steering. A wrecked car
  must always still be able to save itself, or the system is not a mechanic —
  it is a death sentence issued several seconds in advance.

### What wear actually costs
Everything scales continuously with condition, to a floor at zero:

| | healthy | wrecked |
|---|---|---|
| engine power | 100% | 45% |
| climb torque | 100% | 35% |
| momentum ceiling | 100% | 55% |
| lane change rate | 100% | 70% |

Power and torque multiply on a climb, so a half-wrecked car makes about half
the uphill push. The climb is where you feel the neglect, which is right:
it is the part of the route that was always about husbanding momentum.

The engine note sags and roughens with condition too, so you hear the damage
before you look at the gauge.

### The seizure
At zero condition the run does not end — the engine lets go. Power cuts, black
smoke pours out, and the car rolls to a stop under its own dying momentum over
2.6 seconds while the distance you were about to beat slides past. Then
**ENGINE SEIZED**.

A wrecked car can also fail to make a climb the validator guaranteed. That is
not an unfair generation — the guarantee is, and always was, that a *healthy*
car at the weakest legal entry momentum crests every climb. Damage is
self-inflicted and repairable. Two seconds of genuine stall routes into the
seizure rather than leaving anyone grinding uphill at walking pace forever.

### Repair
- **Toolbox crates** in the flat lanes, +26. One per flat segment, placed in
  the rest beat so repairing is never a choice between your car and your line.
  They pulse when the car is actually hurt and sit still when it is not.
- **Every Gate is a free pit stop**, +8. The breather was already a
  checkpoint and an ad slot; it is now also the reason a careful driver is
  never on a one-way road.
- Both are covered by `validatePickups`, so a repair you can see is always a
  repair you can reach.

### Elsewhere
- Vehicles gained an **armour** stat, shown as BUILD in the garage. The MULE
  takes 32% less damage; the DART takes 45% more. No vehicle is best at
  everything, as before.
- Two new missions: grab N repair kits, and reach N metres *above 80%
  condition* — distance is easy, distance with the car intact is the game.
- A condition gauge under the momentum bar, amber below 45% and pulsing red
  below 20%, with a screen-edge flash on every hit.

### Fixed
- **The car had a second car stuck to it.** The painted body shell was
  translated `+depth/2` instead of `−depth/2` after its rotation, parking the
  whole tub one body-width to the side of the chassis. Everything else — skid
  plate, roll cage, lights, wheels — was correctly centred, which is exactly
  why it read as a red vehicle hanging on rather than as a broken model. It
  had been in the mesh since the model was first written.
- `laneRateNow()` used `CFG.laneRate || 11`, so a rate of genuinely zero
  silently became the default. Made explicit.

### A generation rule worth writing down
Adding the toolbox drew one extra number from the route's shared PRNG, which
re-rolled every generator downstream and silently deleted the only chasm from
THE WALL. Caught by the chasm test. The crate's lane is now hashed from the
segment start instead. **New content must never perturb an existing random
stream.**

### Test suite
40 checks across all three routes. Ten are new and cover the whole damage
loop: damage lands, wear costs performance on every axis it claims to, the
ceiling holds even under boost, zero condition produces slow-smoke-stop rather
than a fail state, a clip survives while a square hit kills, crates and gates
repair, every pickup is reachable, and a clean car really does outscore a
wrecked one.

A fifth harness rule earned along the way: **freezing a system by zeroing its
tuning constant only works if the code does not treat zero as "unset".** The
clip test set `laneRate = 0` to hold the car off the centreline; the game read
`|| 11`, restored the default, and dragged the car into a square hit on every
attempt. The fix was to offset the obstacle instead of the car.

## 0.6.0 — the side view stops being a straight line
The brief for this release was blunt: *"the Google no-internet dinosaur game is
more interesting than our side view"*. That is a fair diagnosis, and the cause
was measurable — the dino game asks for a timed input every 2–3 seconds; our
grades averaged one decision per ten. Everything below follows from closing
that gap without cheating the fairness guarantees.

### Three new side-view hazards
- **Rockfalls.** A boulder is armed two seconds out; a shadow grows on the road
  and a whistle sweeps down over exactly the time you have left. Its fall is
  timed against *your predicted arrival*, integrated from the momentum ODE with
  your pedals frozen where they are — so on a descent it accounts for you
  accelerating into it, and on a climb for you decaying into it. Holding your
  input is the one answer that can never work. Brake and it lands ahead of you;
  floor it and you are already past.
- **Overhangs.** A rock arch you must be *grounded* to pass. The anti-air
  hazard: it punishes blind redlining over bumps and rewards reading the road.
  Threading one while airborne is impossible; passing it clean pays.
- **Speed walls.** A cracked barrier on climbs that shatters above a momentum
  threshold and stops you dead below it. The wall glows green when you have
  enough — the wall *is* the readout, so there is no gauge to learn.
- **Whoop strips.** Continuous micro-air on selected segments: texture between
  the set pieces, never a verdict.

### Fairness made a build step (again)
- `validateHazards` runs at world build. No hazard may sit within 35–45 m of a
  launch (a kicker, a ramp, or a crest) — meeting a rockfall or an arch while
  already committed to the air is an unavoidable death, not a decision. No two
  rockfalls within 70 m: two overlapping telegraphs read as one.
- **Rocks are swept out of every launch run-up.** A rock in the approach steals
  ~50 momentum, and the chasm validator sized that gap assuming you arrive with
  all of it. Without this sweep the chasm guarantee was a lie — found by a test
  that entered a chasm at validator momentum and died anyway.
- **Wall thresholds are simulated, not guessed.** Each wall's `need` is 72% of
  what a validator-entry run actually carries to that point, computed with the
  same integration the game runs.
- `validatePickups` moves a lift-drone pod out of any lane whose approach is
  blocked within 34 m, or drops it. A reward you can see but cannot reach is
  worse than no reward — found when the drone test drove into a block sitting
  in the pod's own lane.

### Mid-air control got an authority limit
Holding the throttle across a gap is the natural thing to do — holding it is
how you earned the speed. Under the old torque model that guaranteed a fatal
nose-high landing on *every* jump. The pedals now have ±0.40 rad of authority:
hold one all the way across and you land badly (−34 and a broken chain), not
dead. What kills you is rotation the terrain gave you at launch and you failed
to cancel. `landRough` widened 0.62 → 0.70 to leave that margin honest.

### The side view now looks like a side view
- **The camera squares up.** Camera and target sit at nearly the same z on a
  wide screen, so the road crosses the frame instead of receding into it —
  which is what makes a hill legible at a glance. Because `fov` is vertical and
  horizontal reach scales with aspect, a true profile only fits on a wide
  screen; the framing slides continuously back to the old three-quarter tilt on
  a portrait phone.
- **The near apron is gone in profile.** The terrain is now two meshes over one
  vertex buffer, and the grade camera drops the near half. The road sits on the
  cut earth wall, and the hill finally reads as a silhouette against the sky
  rather than a ribbon across a field. The near leg of every arch goes with it.
- **The earth wall is the bottom half of the screen**, so it is drawn unlit in
  banded strata — a bright topsoil lip that draws the road's edge, then rock
  falling into shadow — instead of a black void facing away from the sun.
- Speed walls rebuilt as staggered courses with a crack running through; arches
  rebuilt as three offset slabs of fallen rock rather than one box.

### Portrait framing
The chase camera backs off and climbs as the screen narrows (up to 7.5 m and
2.6 m at phone aspect) and looks further down the road. Before this the car ate
half a phone screen and the track ahead was unreadable.

### Audio
- A procedural soundtrack on a 25 ms lookahead scheduler: kick and bass always,
  hats above 30% intensity, arp above 52%, pad above 78%. Intensity is 70%
  momentum and 30% combo, so **you hear your own form before you read it**. Key
  and tempo move with the biome; everything ducks inside a gate.
- Impacts rebuilt as noise bursts through a sweeping bandpass rather than
  sawtooth beeps. Haptics on `navigator.vibrate`, gated by a setting.

### Title, settings, onboarding
- A title screen the run plays behind — the car cruises, nothing can touch it,
  no score accrues. Any key is PLAY.
- Sound / music / rumble switches, persisted, mirrored on the title and in
  pause and painted from the same flags so they cannot disagree. MENU in pause.
- One contextual sentence per new hazard, once, while the thing is on screen.

### Fixed
- **`buildWorld`, `switchRoute` and `disposeGroup` had been deleted** by an
  earlier line-range edit. The game could not boot. Restored, with the new
  validators wired in.
- The webfont blocked first paint: a plain stylesheet link stalls the page up
  to 30 s with no network. Now a self-promoting preload over a system stack.
- The redundant static control hint no longer collides with the missions panel
  on phones.

### Test suite: two more ways it lied
Rules 3 and 4 are now documented at the top of `tools/verify.mjs` beside the
first two:
3. *Neutralise mechanics the test is not about.* The collision test drove 40 m
   into an obstacle, collected a lift drone on the way, flew over it, and
   reported that obstacles are not solid.
4. *Aim at an object's live position, not the field it was authored with.* A
   drifter's `lane` is where it started; its `x` is where it is. Steering at
   `lane` missed by two lanes and reported a pass.

29 checks across all three routes, all green.

## 0.5.0 — level rhythm, dynamic difficulty, project scaffold
- **Levels are now paced like music: verse → chorus → chorus → rest.** From the
  endless-runner DDA literature: rest chunks "where no actions are required"
  let players "learn parts of the level".
- **The chorus repeats.** This reverses the no-repeat rule from 0.1.0, which
  bought variety at the cost of mastery. A pattern seen once cannot be learned;
  seen twice in a row, a death becomes a lesson. Variety now lives *between*
  phrases, not inside them.
- The rest is not dead time — it is where the coin runs and drone pods sit, so
  recovery and income are the same beat. Flat segments lengthened to 470–700 m
  to fit a full phrase (rest beats went from 4 to 16 across a route).
- **Light DDA that never bends a rule.** A skill estimate from the last six run
  distances scales world pace ×0.88–1.14. Every fairness guarantee is derived
  from *maximum* legal speed, so a slower player only ever gets more margin.
- Project scaffold: `npm run dev` (watch + serve), `npm run build`,
  `npm test` (headless suite), README, design docs.
- Test suite hardened after it reported a false failure — it had grabbed a
  laterally-oscillating drifter and never actually collided with it.

## 0.4.0 — air control, lift drone, boost, routes
- **Fixed: every lane was mirrored.** three.js cameras look down local −Z, so
  with the chase camera behind the vehicle the camera's right vector is world
  −X. Higher lane index rendered on the left. Fixed at the lane mapping so
  obstacles and player stay consistent. (Do **not** carry this flip into Unity,
  which is left-handed.)
- **Fixed: obstacles rode along with the player.** A near miss set `o.hit`, and
  the collision loop skipped anything flagged — but traffic and drifters keep
  moving, so one near miss let them pass through and stay there. Scoring and
  collision are now separate flags.
- Mid-air pitch control with three landing outcomes, plus an attitude dial.
- Launch ramps on descents, kept 55 m clear of chasm kickers.
- Lift drone pickup + always-visible sky coin trails.
- Earned boost that smashes obstacles.
- Three selectable routes; world rebuilds on switch.
- `window.__hd` now exposes live getters — a boot snapshot went stale on rebuild
  and reported route switching as broken when it was fine.

## 0.3.0 — retention layer
- Missions (three at a time) and a permanent score multiplier.
- Score separated from distance.
- Two-prompt contextual onboarding that clears on player action.
- Revive at the last gate, replaying the gate beat.
- Garage with three vehicles; coins finally spend.
- Continuous momentum-driven engine audio.
- Pause. Opening flat lengthened to 520 m — the first obstacle used to land on
  top of the first tutorial prompt.

## 0.2.0 — rendering
- Shader sky with sun, glow and drifting clouds; PMREM environment per biome.
- Real directional shadows on a frustum that rides with the vehicle.
- Three biomes as three times of day, blended at the gate.
- Instanced set dressing chunked by distance; distant ridge silhouettes.
- Hand-written post chain: bloom, ACES, vignette, grain, speed aberration.
- **Fixed: the chasm validator measured the wrong quantity** — gap width without
  the kicker's run-up, so every chasm was unclearable. Three test passes missed
  it because wall-clock loops in a 2 fps software renderer never reached the gap.

## 0.1.0 — content
- 12-pattern library, tier-gated; no-repeat window (weighted random alone
  produced visibly lumpy stretches).
- Side-view hazards solvable by speed alone: chasms, boulder chase, rocks,
  boost pads, crest markers.
- Lane widening 3 → 4 → 5, announced at the gate.
- Coins, combo chain, milestones, localStorage progress.
- Sight Rule promoted from documentation to an enforced generator constraint.

## 0.0.1 — Stage 0
- Grey-box answer to one question: does the Gate feel like a beat or a stumble?
- Momentum as the single resource. Crest Kiss and Redline.
- Climb validator: 18 softenings, 0 rejections on the first seed. Without it the
  last third of the route was unwinnable.
