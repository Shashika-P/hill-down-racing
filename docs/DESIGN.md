# Hill Down Racing — Design Core

## The thesis

Two modes, one resource. The flat is how you pay for the hills.

- **Flat — The Run.** Third person, 3 → 4 → 5 lanes. Two inputs only: change
  lane, jump. No slide (a downward swipe collides with the OS notification
  shade and the natural one-handed thumb rest).
- **Grade — The Grade.** Side profile, one lane, throttle and brake only.
- **Momentum** is earned on the flat, multiplied by gravity on descents, spent
  on climbs. **There is no fuel pickup anywhere.** That single consequence is
  what stops this being two games stapled together.

## The Gate

1.2 s, between every mode change. Input sealed, collision off, speed locked,
camera swings, momentum banked and stamped, next segment announced, one tone on
release, then 0.45 s of hidden immunity.

Under 0.8 s the player has not re-oriented. Over 1.6 s it reads as a loading
screen. **The exact number is still unsettled — the pause menu lets you switch
between 0.8 / 1.2 / 1.6 s while playing.**

It is also the revive checkpoint, the only sane place for an ad offer, the only
place lane count or biome may change, and the run's metronome (8–14 per run).

## Replacing air time

Hill Climb Racing pays you to fly. This pays you to never leave the ground.

- **Crest Kiss** — cut throttle inside a 260 ms window before a hilltop and stay
  glued, carrying full momentum. ×1.35, chainable. White road markings 26 m
  before every crest teach it.
- **Redline** — throttle past 80% on a descent: momentum accrues far faster,
  grip drops to 55%.
- **Mid-air pitch** — throttle lifts the nose, brake drops it. Landing within
  14° of the slope is perfect (+22); beyond 36° ends the run. Because being
  airborne already drains momentum, this is damage limitation, not a reward.
  With neither pedal held the vehicle drifts level: a passive player scrapes but
  survives.

## Placement rules (absolute)

1. Never combine a mandatory jump with a mandatory lane change inside the same
   0.55 s window. The player has one thumb.
2. Every **lane pattern** blocks at most *n−1* lanes. A player who freezes
   survives it.
3. Full-width obstacles are the deliberate exception and are fenced: never
   within 1.2 s of a lane pattern, never in the first three patterns of a run.

Rule 2 was originally written over "every pattern" and the generator
contradicted it immediately — a mandatory jump has no free lane by definition.
A rule stated over "every X" when it is really about one *kind* of X will pass
review and fail at the first line of code.

## Fairness as a build step

Three validators run before any content can be served:

| Validator | Guarantees |
|---|---|
| `validateClimbs` | every climb crests at the weakest legal entry momentum |
| `validateChasms` | the kicker clears run-up **plus** gap width |
| `validateSightRule` | `visible_road_ahead ≥ 1.6 × speed × 0.55 s` |

The sight rule is not checked after the fact — the generator derives its spacing
from it. The chasm validator originally measured gap width alone and ignored the
run-up, which made every chasm unclearable; game and validator now share one
constant (`KICK_OFFSET`) and one launch function so they cannot drift.

A climb-heavy route needed 25 softenings versus 11 for a descent-heavy one.
Content variety is cheap *because* fairness is guaranteed.

## Economy targets (researched, not aspirational)

| Metric | Target | Note |
|---|---|---|
| D1 | 35% | all-genre average is 27%; best genre 33% |
| D7 | 20% | hybrid-casual's own figure; match averages 14% |
| D30 | 10% | hyper-casual averages 1.4% — that gap is the meta |
| ARPDAU | $0.15–0.50 | hyper-casual is $0.03–0.08 |
| CPI (US Android) | $1.50–3.50 | LTV must clear this |
| Revenue mix | 65/35 IAP/ads | where HCR2 landed; category sits at 71/29 |
| Session | 3–6 min | 4–5 runs of 75–110 s |

Fingersoft's own trajectory is the strongest evidence available: HCR1 shipped
80% ads / 20% IAP, HCR2 landed at 65% IAP, HCR3 is IAP-primary on a season pass.

## Retention layer

- **Missions** — three at a time from a pool of ten. Clearing the set raises a
  permanent score multiplier (+0.1) and rolls a new set. This is the structure
  Subway Surfers uses and it is the reason players start run N+1.
- **Score ≠ distance.** Distance is what you survived; score is what you did.
  `(distance + coins×12 + nearMiss×15 + kiss×120 + gates×60 + boost×40) × mult`.
- **Onboarding** is two in-world prompts that never block input and clear the
  moment the skill is demonstrated. The aha moment — the camera flipping to
  profile — lands at about 21 seconds.
- **Revive** returns you to the last gate and replays the gate beat.
- **Boost** charges only from skilful play and smashes obstacles rather than
  granting immunity.
- **Lift drone** carries the vehicle over everything for 8 s. Sky coin trails
  are visible whether or not you have one — they advertise the mechanic.

## Vehicles — the guard

No vehicle may be best at both flat and grade. Every gain on one axis is paid
for on the other, and the garage draws the two as opposing bars.

| | Lane change | Climb torque | Jump | Cost |
|---|---|---|---|---|
| Scrapper | 11 | 0.55 | 9.6 | free |
| Mule | 8.4 | 0.68 | 8.9 | 900 |
| Dart | 15.5 | 0.44 | 10.7 | 2,600 |

## Open

Real-device frame rate is unmeasured. Gate length is unsettled. No daily
challenge or leaderboard yet — the seeded determinism that would make one fair
is already in place.
