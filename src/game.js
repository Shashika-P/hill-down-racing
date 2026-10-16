import * as THREE from 'three';
import { platform } from './platform.js';
import { createCloudSync } from './cloudsync.js';
import { SAVE_SCHEMA } from './savesync.js';

/* ==================================================================
   HILL DOWN RACING — Stage 2
   Two modes, one resource. Flat = earn, descent = multiply, climb = spend.

   Design constraint that shapes the hills: in profile view the player has
   throttle and brake only — no jump. Every grade hazard must be solvable
   by speed management alone, never by dexterity.
   ================================================================== */

/* ------------------------------------------------------------ biomes
   Each biome is a time of day, not a palette swap. Sun angle, colour,
   intensity, sky, cloud cover and fog all move together. */
const BIOMES = [
  {
    id: 'valley', label: 'GREEN VALLEY',
    skyTop: 0x2F6FA8, skyMid: 0x8FBBD8, skyLow: 0xDCE8E6,
    sunCol: 0xFFF4DC, sunInt: 2.6, sunDir: [-0.42, 0.78, 0.28],
    hemiSky: 0xA8C8DE, hemiGround: 0x46543C, hemiInt: 0.55,
    fog: 0xC8DCE2, fogNear: 120, fogFar: 460, cloud: 0.50,
    ground: 0x6C8A54, groundLo: 0x4A6238, road: 0x3C4240, earth: 0x6B5A38,
    rock: 0x74786A, tree: 0x2E4A28, trunk: 0x3D3226, exposure: 1.0,
  },
  {
    id: 'canyon', label: 'RED CANYON',
    skyTop: 0x3E5F92, skyMid: 0xC98F5E, skyLow: 0xF0C89A,
    sunCol: 0xFFCE8A, sunInt: 3.0, sunDir: [-0.78, 0.30, 0.22],
    hemiSky: 0xE0B48A, hemiGround: 0x5A3524, hemiInt: 0.50,
    fog: 0xE8C8A2, fogNear: 100, fogFar: 420, cloud: 0.30,
    ground: 0x9C6440, groundLo: 0x74432A, road: 0x4A403A, earth: 0x8A4E2C,
    rock: 0x8F5F3C, tree: 0x5C6236, trunk: 0x4A3524, exposure: 0.94,
  },
  {
    id: 'ridge', label: 'COLD RIDGE',
    skyTop: 0x24365C, skyMid: 0x6C86A8, skyLow: 0xB6C4D2,
    sunCol: 0xD2E0F4, sunInt: 2.0, sunDir: [0.36, 0.44, -0.5],
    hemiSky: 0x9DB2CC, hemiGround: 0x44505E, hemiInt: 0.88,
    fog: 0xAEBECE, fogNear: 80, fogFar: 340, cloud: 0.72,
    ground: 0x91A2B2, groundLo: 0x6B7887, road: 0x4A535D, earth: 0x5A6572,
    rock: 0x94A0AC, tree: 0x445F5D, trunk: 0x403E42, exposure: 1.22,
  },
];

/* ---------------------------------------------------------------- palette
   PROTECTED HUES. Each of these colours means one thing and is never used as
   ambient scenery, so the meaning can be learned once and trusted everywhere:

     dark charcoal + amber   a thing that will end your run
     cyan                    a thing that helps you (boost, ramp, drone, ghost)
     gold                    a thing you collect
     green                   repair
     red                     damage happening to YOU — flashes and gauges only,
                             never an object, so it never competes with itself

   The reason hazards are built from VALUE (near-black) rather than hue is
   that one of the three biomes is itself red-orange. A red obstacle is
   invisible in the canyon. A near-black one with a saturated warning band
   reads against green grass, red rock and grey snow alike — because the
   backgrounds differ in hue but they are all MID-VALUE, and nothing else in
   the world is this dark. Value structure survives biome changes; hue does
   not. It is also the only version that survives a colour-blind viewer. */
const PAL = {
  lane: 0xF4F7F3, car: 0xE39A2C, carDeep: 0xB0731A, carDark: 0x2A2622,
  glass: 0x1E2C33, wheel: 0x181C1F, rim: 0xC2C8C4,
  hazard: 0x1B1E21,          // the shared body value for everything lethal
  warn: 0xF2A035,            // the shared warning band
  block: 0x1B1E21, bar: 0xF2A035, ramp: 0x2FD3E2,
  coin: 0xF5C445, boost: 0x1ACADA, gate: 0x1E2522, gateGlow: 0x1ACADA,
  traffic: 0x24282C, chaser: 0x5A4A3C, shadow: 0x0E1210,
  lamp: 0xFFF2CE, brake: 0xFF3A1E,
};

const CFG = {
  laneW: 3.4, carHalf: 1.05,
  gravity: 26, jumpV: 9.6,
  momMin: 0, momMax: 760, speedK: 11, vMin: 2, vMax: 42,
  engine: 32, engineBase: 32, climbEngine: 0.55, redlineMul: 1.6, brake: 78,
  gravK: 150, dragK: 0.034, flatAuto: 7,
  nearMiss: 6, goodLand: 12, badLand: -20, rockHit: -55, boostPad: 45,
  crestMul: 1.35, crestWindow: 0.26,
  gateDur: 1.2, postGateImmune: 0.45,
  coinMagnet: 2.6, comboWindow: 2.4,

  /* ---- the chain and the two multipliers ------------------------------
     chainDecay is in METRES of road, not seconds. A time window would make
     the chain easier at 3x ramp, which is backwards: the fast half of the
     game would be the forgiving one. 165 m is roughly 5.5 s at base flat
     speed and stays 165 m at every ramp, so the chain gets genuinely harder
     as the world speeds up because the events are further apart in time.

     chainStep/chainCap: +12% per link, capped at +180%. Ten links is a
     2.2x on everything the chain is holding, which is worth a real risk and
     is not so large that one lucky run owns the board.

     momScoreK: score rate = 1 + M/250, so a stalled car is x1.0 and a car at
     the 760 cap is x4.04. This is the line that makes climbs a tax on your
     multiplier rather than merely a survival problem. */
  chainDecay: 165, chainStep: 0.12, chainCap: 1.8,
  /* chainUnit converts triangular link value into score. The curve is
     deliberately convex — a 5-chain is worth ~190, a 10-chain ~1000, a
     20-chain ~4700 — because a push-your-luck system whose payout grows
     linearly gives you nothing to agonise over. Convexity is what makes the
     last link before a Gate a genuine decision rather than a formality. */
  chainUnit: 8,
  momScoreK: 250,
  /* Endowed progress. Every ladder opens this fraction full, with the goal
     inflated to match so the real work is unchanged. The car-wash field
     study measured 19% -> 34% completion from exactly this constant. */
  endow: 0.18,

  /* ---- the fast line ---------------------------------------------------
     Proximity pricing, borrowed from bullet-hell grazing. Holding the centre
     of your lane pays a bonus that scales with how precisely you hold it.

     This exists to solve a specific, measured problem: at 3x ramp the sight
     rule FORCES ~103 m between obstacles, so the fast mode hands out FEWER
     decisions than the slow one. The fast line adds a decision every metre
     with no reaction requirement at all — only a precision requirement — so
     it consumes exactly zero of the spacing budget and cannot violate
     fairness. It scales with the ramp, so it is worth most where the road is
     emptiest. */
  lineWidth: 0.62,       // m either side of lane centre that pays anything
  lineBonus: 0.85,       // at a perfect hold, +85% on top of the flow rate

  /* ---- input forgiveness ----------------------------------------------
     Buffer PRESSES, never holds. Execute the buffered input the instant it
     becomes legal rather than at the end of the window: same window, much
     snappier feel. A window the player notices is a cheat; one they do not
     is craft. */
  inputBuf: 0.10,        // s — a lane change or jump asked for slightly early
  coyote: 0.10,          // s — you may still jump just after leaving the lip
  landGrace: 0.09,       // s — rotation still counts toward the landing angle
  landSnap: 0.055,       // rad — a hidden nudge toward the nearest good bracket
  swipeMin: 0.085,       // fraction of viewport width that commits a swipe
  swipeMaxT: 320,        // ms — longer than this is a drag, not a flick
  swipeLock: 80,         // ms — re-arm delay, so one flick is not two lanes
  airTorque: 3.1,        // rad/s^2 applied by the pedals while airborne
  airDamp: 1.9,
  airAuth: 0.40,         // rad — how far the pedals ALONE can rotate you
  landClean: 0.24, landCleanBase: 0.24,   // rad — within this of the slope is clean
  landRough: 0.70,       // beyond this you are on your roof
  jetTime: 8.0, jetHeight: 7.2,
  boostTime: 3.4, boostM: 540,
  condMax: 100,          // raised by chassis upgrades

  /* ---- the flight ---------------------------------------------------
     Endless runners lose players to hypnosis: the same converging lines,
     the same read, until the senses dull and someone puts the phone down.
     The flight is a palate cleanser — the one stretch where the rules change
     completely, and it is placed exactly where the ground game is weakest.

     At full ramp, fairness FORCES long empty gaps (the sight rule at 3x needs
     103 m between decisions). Rather than fight that, the flight occupies it:
     a wide-open swooping section is the right thing to be doing on a stretch
     where the ground could not legally give you obstacles anyway. */
  flyTime: 19,           // seconds aloft. At 2x that is still ~1 km of route,
                         // which is a real chunk of the map — long enough to
                         // be a break, short enough not to be a second game
  flyLow: 6, flyHigh: 46,
  flyLift: 34,           // m/s^2 of thumb authority on altitude
  flySink: 3.4,          // m/s the glider loses if you do nothing
  flyDamp: 2.4,
  flySide: 26,           // m/s of lateral drift authority
  flyBand: 17,           // half-width of the flight corridor
  flyEnter: 1.5, flyExit: 2.0,
  fallWarn: 1.25,        // fallback telegraph length
  fallLead: 2.0,         // seconds of warning: the arming distance, in time
  /* Braking on the ground trims SPEED directly, not only momentum. Momentum
     above the speed cap (a fast car, a steep descent) used to have to bleed off
     before the brake changed the car's speed at all, so a brake pressed at the
     rockfall warning failed about 1 time in 4: the taught answer did not
     always work, and it failed the fastest players most. */
  brakeBite: 0.35,       // fraction of speed a fully-applied ground brake removes

  /* ---- condition ----------------------------------------------------
     The vehicle is a resource you spend, alongside momentum. Momentum is
     spent and re-earned every few seconds; condition only falls, and can
     only be bought back by choosing to go and get it. That asymmetry is
     the whole point: momentum is how you play a corner, condition is how
     you play a RUN. A driver who takes every gap flat-out gets a fast
     2 km; a driver who protects the car gets a slow 6 km, and the score
     bonus is set so the second one wins.

     Damage never touches the brake, and never touches steering enough to
     make an obstacle unavoidable — a damaged car must always still be
     able to save itself, or the system is just a delayed death. */
  dmgClip: 22,           // clipping a flat obstacle: survivable, expensive
  dmgRock: 9,            // a rock on the grades
  dmgRough: 13,          // a rough landing (past landClean, inside landRough)
  dmgHard: 7,            // a hard flat landing
  dmgWhoop: 3,           // bottoming out on a whoop strip
  dmgWall: 6,            // smashing a speed wall costs the car something
  repairCrate: 26,       // a toolbox in the lanes
  repairGate: 8,         // free, every gate — the breather is also a pit stop
  smokeAt: 45,           // condition below which the engine starts smoking
  limpAt: 20,            // below which the warning turns red and audio coarsens
  seizeTime: 2.6,        // seconds from seizure to full stop
  // performance floor at zero condition, as a fraction of a healthy car
  wearPower: 0.45, wearClimb: 0.35, wearTop: 0.55, wearLane: 0.70,
  condBonus: 0.5,        // a full-condition finish is worth +50% score
};

const LANE_STEPS = [{ at: 0, n: 3 }, { at: 1200, n: 4 }, { at: 3000, n: 5 }];

/* ------------------------------------------------------------ vehicles
   Design guard from the bible: no vehicle may be best at both flat and
   grade. Every gain on one axis is paid for on the other. */
const VEHICLES = [
  { id: 'scrapper', name: 'SCRAPPER', cost: 0, color: 0xE39A2C,
    lane: 11, climb: 0.55, jump: 9.6, drag: 0.034, armour: 1.0,
    blurb: 'Balanced. Good everywhere, best nowhere.' },
  { id: 'mule', name: 'MULE', cost: 900, color: 0xC2603A,
    lane: 8.4, climb: 0.68, jump: 8.9, drag: 0.030, armour: 0.68,
    blurb: 'Heavy. Holds momentum uphill and takes a hit. Slow between lanes.' },
  { id: 'dart', name: 'DART', cost: 2600, color: 0x36BFAE,
    lane: 15.5, climb: 0.44, jump: 10.7, drag: 0.040, armour: 1.45,
    blurb: 'Light. Snaps lane to lane, bleeds on climbs, dents if you look at it.' },
];

/* ============================================================ ECONOMY
   Coins were previously a number that bought two cars and then had nothing
   left to do. An idle currency is worse than no currency: it turns every coin
   on the road into a reward the player has learned to ignore.

   So: three permanent upgrade tracks per vehicle, a boost that levels, and
   consumable gear. Each track is deliberately tied to a DIFFERENT part of the
   game, so choosing what to buy is a statement about how you drive:

     ENGINE      power and climb torque    — for the player who runs THE WALL
     SUSPENSION  steering and landings     — for the player who lives on the flat
     CHASSIS     condition and armour      — for the player who wants distance

   Upgrades are per-vehicle, not per-account. That means a second car is not
   strictly better than a fully-upgraded first one, which keeps the garage a
   choice rather than a ladder. */
/* The cost curve, measured rather than guessed.

   A first run yields about 34 coins; a competent one about 110; a long one
   about 600. Against the original curve the cheapest upgrade was 220, so a new
   player finished their FIRST SESSION unable to buy anything — and a shop you
   cannot use is a shop you do not learn exists. The first tier of every track
   is now deliberately cheap enough to land in session one, and the curve
   steepens hard afterwards. Full build of one car is still ~18k, about a
   hundred good runs, which is the long tail. */
const UP_TRACKS = [
  { id: 'eng', name: 'ENGINE', max: 5, cost: [120, 440, 950, 1600, 2600],
    blurb: 'Power everywhere, and torque on the climbs.' },
  { id: 'sus', name: 'SUSPENSION', max: 5, cost: [100, 400, 850, 1450, 2400],
    blurb: 'Snappier lane changes, and landings you can save.' },
  { id: 'cha', name: 'CHASSIS', max: 5, cost: [140, 500, 1050, 1850, 3000],
    blurb: 'Takes a hit. Every panel is one more mistake you survive.' },
];
const upLevel = (vid, track) => (save.up && save.up[vid] && save.up[vid][track]) || 0;
const upCost = (track, lvl) => {
  const t = UP_TRACKS.find((x) => x.id === track);
  return lvl >= t.max ? null : t.cost[lvl];
};

/* The boost is its own ladder because it is the one thing every player uses
   regardless of style, which makes it the safest first purchase in the game —
   and a good first purchase is what teaches someone that coins are worth
   collecting at all. */
const BOOST_TIERS = [
  { t: 3.4, cost: 0 },
  { t: 3.9, cost: 420 },
  { t: 4.4, cost: 900 },
  { t: 4.9, cost: 1700 },
  { t: 5.6, cost: 2900 },
];

/* Three consumables, not seven. Each needs a button, a tutorial, art and a
   balance pass, and Subway Surfers leads the genre with four. Three that are
   understood beats seven that are noise — and every one of these answers a
   DIFFERENT question the player is asking in the moment:

     MORTAR   "that one, specifically, needs to not be there"
     SPRING   "I cannot solve this line, get me out"
     MAGNET   "I am safe, let me cash in"  */
/* Consumables are a REGULAR purchase, not a milestone. At the original 280-340
   a new player needed nine runs for one pack, which made them something you
   hoard rather than something you use — and gear you never spend teaches
   nothing. Priced so a competent run buys a pack. */
const GEAR = [
  { id: 'mortar', name: 'MORTAR', icon: '◈', pack: 5, cost: 190, cap: 40,
    blurb: 'Tap: destroy the next obstacle in your lane. Double-tap (3 shells): level 100 m of it.' },
  { id: 'spring', name: 'SPRING', icon: '⇧', pack: 3, cost: 165, cap: 25,
    blurb: 'Launches you clean over everything for about 60 m. The panic button.' },
  { id: 'magnet', name: 'MAGNET', icon: '◎', pack: 3, cost: 150, cap: 25,
    blurb: 'Ten seconds of pulling every coin on the road to you.' },
];
const gearById = (id) => GEAR.filter((g) => g.id === id)[0];
const gearCount = (id) => (save.gear && save.gear[id]) || 0;

/* A rotating daily offer. One item, one third off, replaced at UTC midnight —
   the same seed trick as the daily run. It is the shop's reason to be opened
   on a day when the player was not otherwise going to buy anything. */
function dealOfDay(key) {
  const k = key || dayKey();
  let h = 5381;
  for (let i = 0; i < k.length; i++) h = ((h << 5) + h + k.charCodeAt(i)) >>> 0;
  const pool = GEAR.map((g) => ({ kind: 'gear', id: g.id }))
    .concat(UP_TRACKS.map((t) => ({ kind: 'up', id: t.id })));
  return { key: k, pick: pool[h % pool.length], off: 0.34 };
}
function dealPrice(base) { return Math.max(40, Math.round(base * (1 - dealOfDay().off) / 10) * 10); }
function isDeal(kind, id) {
  const d = dealOfDay().pick;
  return d.kind === kind && d.id === id;
}

/* ============================================================ REST STOPS
   A pit stop every fifth gate, and the second half of the economy: the shop
   before a run is where you plan, the rest stop mid-run is where you gamble.
   Spending here costs coins you have ALREADY EARNED THIS RUN and might still
   lose, which is a different and better decision than spending from the bank.

   NEGLECT rather than a fatigue meter. Momentum and condition work as a pair
   because they move in opposite directions; a third slow-draining bar behaves
   exactly like condition and would only add something to read. So skipping a
   stop does not fill a gauge — it applies a stacking debuff to the meters that
   already exist. Two bars is plenty. */
const REST_ITEMS = [
  { id: 'fuel', name: 'FILL HER UP', cost: 60, icon: '⛽',
    blurb: 'Momentum topped to the brim. Straight back up to speed.' },
  { id: 'repair', name: 'PATCH THE PANELS', cost: 120, icon: '🔧',
    blurb: 'Half the damage undone. The cheapest repair on the route.' },
  { id: 'drink', name: 'ENERGY DRINK', cost: 45, icon: '🥤',
    blurb: 'Clears the neglect. You feel almost professional.' },
  { id: 'cheap', name: 'BARGAIN BIN DRINK', cost: 10, icon: '🥫',
    blurb: 'Clears the neglect for a tenth of the price. Best before: unclear.' },
  { id: 'code', name: 'MYSTERY PASSCODE', cost: 480, icon: '❔',
    blurb: 'The attendant will not say what it does. He is smiling.' },
];
const restItem = (id) => REST_ITEMS.filter((r) => r.id === id)[0];

// each skipped stop stacks. It costs handling in both rulesets and damage
// resistance in the one that has damage — never so much that a neglected car
// cannot save itself, for the same reason damage never touches the brake.
const NEGLECT_MAX = 4;
function neglectLane() { return 1 - Math.min(NEGLECT_MAX, S.neglect) * 0.07; }
function neglectArmour() { return 1 + Math.min(NEGLECT_MAX, S.neglect) * 0.22; }

/* ============================================================ THE FLIGHT
   Implemented as a MODE, not as a new segment type.

   A new segment type would mean new terrain, new road geometry, new height
   functions and a new set of fairness validators — for a phase that lasts
   twenty-six seconds. Instead the car simply leaves the road: the route keeps
   generating underneath exactly as it always did, and the flight is a
   different set of rules about where the car may be. Landing is then just
   descending back to y = 0 on a road that never stopped existing.

   The air content is generated per launch rather than baked into the route,
   because it depends on the speed the player arrives at — which in Rush Hour
   is not known until they get there. */
function buildFlyContent(route) {
  const rnd = route.rnd;
  const launches = [];
  const flats = route.segs.filter((sg) => sg.type === 'flat' && sg.z0 > 900);
  // roughly one launch per five segments, always on a flat with room to run
  for (let i = 2; i < flats.length; i += 5) {
    const sg = flats[i];
    if (sg.len < 420) continue;
    launches.push({ z: sg.z0 + sg.len * 0.42, used: false, seg: sg });
  }
  return { launches };
}

/* Rings of coins to swoop through, and sparse drifting hazards.

   The hazards are deliberately NOT fatal in either ruleset. The flight exists
   to break the tension, and a phase that can end your Rush Hour run is not a
   break — it is the same anxiety in a different costume. They cost momentum
   and your combo, which is enough to make the corridor worth reading without
   turning the palate cleanser into another exam. */
function makeFlyRoute(z0, speedMs) {
  const rings = [], hazards = [];
  const span = Math.min(speedMs * CFG.flyTime, Math.max(200, route.length - z0 - 260));
  // spacing scales with speed for the same reason everything else does
  const step = Math.max(70, speedMs * 1.5);
  let z = z0 + 110;
  let y = 20, x = 0;
  while (z < z0 + span - 60) {
    // a ring is an arc of coins: swooping THROUGH one is the whole verb
    y = clamp(y + (Math.random() - 0.5) * 22, CFG.flyLow + 5, CFG.flyHigh - 6);
    x = clamp(x + (Math.random() - 0.5) * 20, -CFG.flyBand + 4, CFG.flyBand - 4);
    rings.push({ z, x, y, r: 5.2 + Math.random() * 2.4, taken: 0 });
    if (Math.random() > 0.45) {
      hazards.push({
        z: z + step * 0.5,
        x: clamp(x + (Math.random() > 0.5 ? 1 : -1) * (9 + Math.random() * 8),
          -CFG.flyBand, CFG.flyBand),
        y: clamp(y + (Math.random() - 0.5) * 20, CFG.flyLow + 3, CFG.flyHigh - 3),
        r: 3.1 + Math.random() * 1.4, hit: false, phase: Math.random() * 6.28,
      });
    }
    z += step;
  }
  return { rings, hazards, z0, z1: z0 + span };
}

/* ============================================================ THE DAILY
   Racing is near the bottom of every genre for D7 retention (2.86% median,
   GameAnalytics 2025) despite racing players logging MORE minutes per day
   than casual or arcade players. The genre's problem is not session quality,
   it is that there is no reason to open the app tomorrow.

   A seeded daily fixes that honestly, with no timer, no energy and nothing to
   buy. Everyone gets the SAME route, the same vehicle and the same modifier,
   and everyone gets ONE attempt. The scarcity creates real stakes; the shared
   seed makes the score comparable, which is what turns a solo number into a
   conversation. Tomorrow is a different puzzle rather than the same grind. */
const DAILY_MODS = [
  { id: 'clean', name: 'SHOWROOM', blurb: 'Damage counts double. Bring it back in one piece.',
    apply: () => { CFG.armour *= 2; } },
  { id: 'noboost', name: 'NO BOOST', blurb: 'The boost is welded shut. Momentum is all you have.',
    apply: () => { CFG.dailyNoBoost = true; } },
  { id: 'thirsty', name: 'THIN AIR', blurb: 'The engine makes less power. Every crest matters.',
    apply: () => { CFG.engine *= 0.82; } },
  { id: 'glass', name: 'GLASS FRAME', blurb: 'Half condition to start. No second chances.',
    apply: () => { S.cond = 50; } },
  { id: 'greased', name: 'GREASED', blurb: 'Lane changes are slow and lazy. Read further ahead.',
    apply: () => { CFG.laneRate *= 0.62; } },
];

// UTC so that everyone's day rolls over together — a local-time daily means
// two players "on the same day" can be racing different seeds
function dayKey(d) {
  const t = d || new Date();
  return t.getUTCFullYear() + '-' + String(t.getUTCMonth() + 1).padStart(2, '0')
    + '-' + String(t.getUTCDate()).padStart(2, '0');
}
function dailyPlan(key) {
  const k = key || dayKey();
  let h = 2166136261;
  for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); }
  h = h >>> 0;
  // `>>>`, not `>>`: the FNV hash fills all 32 bits, and a signed shift of a
  // value above 2^31 comes back NEGATIVE, which indexes off the front of the
  // array and hands you `undefined`. Found by the test that walks 60 days.
  return {
    key: k,
    route: ROUTES[h % ROUTES.length].id,
    vehicle: VEHICLES[(h >>> 7) % VEHICLES.length].id,
    mod: DAILY_MODS[(h >>> 13) % DAILY_MODS.length],
    seed: h,
  };
}

/* ------------------------------------------------------------ routes
   Same systems, different rhythm. The climb validator keeps every one of
   them fair automatically, which is what makes a climb-heavy map shippable. */
const ROUTES = [
  { id: 'green', name: 'GREEN MILE', seed: 20260822,
    blurb: 'Balanced descents and climbs. Learn the game here.',
    order: ['descent', 'climb', 'descent', 'climb', 'descent',
            'climb', 'descent', 'climb', 'descent', 'climb'] },
  { id: 'drop', name: 'THE DROP', seed: 771203,
    blurb: 'Descent-heavy. Fast, loose, and full of chasms.',
    order: ['descent', 'descent', 'climb', 'descent', 'descent',
            'climb', 'descent', 'descent', 'climb', 'descent'] },
  { id: 'wall', name: 'THE WALL', seed: 314159,
    blurb: 'Climb after climb. Every metre of flat matters.',
    order: ['climb', 'descent', 'climb', 'climb', 'descent',
            'climb', 'climb', 'descent', 'climb', 'climb'] },
];
const routeById = (id) => ROUTES.filter((r) => r.id === id)[0] || ROUTES[0];

/* ------------------------------------------------------------ missions
   Three at a time. Clearing all three raises a permanent score multiplier —
   the structure Subway Surfers uses, and the reason players start run N+1. */
/* Missions are TIERED BY SESSION LENGTH, on the Jetpack Joyride shape.

   Exactly three are active, and they are drawn one from each tier:

     short  ~30 s - 2 min   closes on a commute-length go
     medium ~2 - 10 min     closes on a normal session
     long   ~10 min+        gives a committed session somewhere to go

   The load-bearing property is that EVERY session length closes at least one
   loop. A flat list of three random goals leaves the player who has ninety
   seconds with nothing they can finish, and a player who finishes nothing
   has no reason to have played.

   `tier` is the session bracket. `cross` marks the goals that span both
   halves of the game — those are the ones only this game can ask, and they
   are the reason the Gate is a content engine rather than a genre mashup. */
const MISSION_POOL = [
  // ---- short: one good stretch of road
  { id: 'kiss',  tier: 0, per: false, base: 3,   step: 2,   metric: 'kiss',   text: (n) => 'Land ' + n + ' crest kisses' },
  { id: 'near',  tier: 0, per: false, base: 12,  step: 8,   metric: 'near',   text: (n) => 'Squeeze past ' + n + ' obstacles' },
  { id: 'boost', tier: 0, per: false, base: 6,   step: 4,   metric: 'boost',  text: (n) => 'Hit ' + n + ' boost pads' },
  { id: 'bar',   tier: 0, per: false, base: 9,   step: 6,   metric: 'bar',    text: (n) => 'Clear ' + n + ' barriers' },
  { id: 'land',  tier: 0, per: false, base: 5,   step: 4,   metric: 'land',   text: (n) => 'Stick ' + n + ' perfect landings' },
  { id: 'chain', tier: 0, per: true,  base: 7,   step: 3,   metric: 'chain',  text: (n) => 'Reach a ' + n + 'x chain' },

  // ---- medium: a run that goes somewhere. Cross-mode goals live here.
  { id: 'dist',  tier: 1, per: true,  base: 700, step: 220, metric: 'dist',   text: (n) => 'Reach ' + n + ' m in a single run' },
  { id: 'coins', tier: 1, per: false, base: 45,  step: 30,  metric: 'coins',  text: (n) => 'Collect ' + n + ' coins' },
  { id: 'gate',  tier: 1, per: false, base: 8,   step: 5,   metric: 'gate',   text: (n) => 'Cross ' + n + ' gates' },
  { id: 'gap',   tier: 1, per: false, base: 3,   step: 2,   metric: 'gap',    text: (n) => 'Jump ' + n + ' chasms' },
  { id: 'wall',  tier: 1, per: false, base: 4,   step: 3,   metric: 'wall',   text: (n) => 'Smash ' + n + ' speed walls' },
  { id: 'fix',   tier: 1, per: false, base: 4,   step: 3,   metric: 'fix',    text: (n) => 'Grab ' + n + ' repair kits' },
  // THE cross-mode goal: chain on the hill, hold it through the flat, bank it
  { id: 'bank',  tier: 1, cross: true, per: false, base: 5, step: 3, metric: 'bank',
    text: (n) => 'Bank a chain at ' + n + ' different gates' },
  { id: 'line',  tier: 1, per: false, base: 900, step: 400, metric: 'line',
    text: (n) => 'Hold the fast line for ' + n + ' m' },

  // ---- long: a session, not a run
  { id: 'bankone', tier: 2, cross: true, per: true, base: 900, step: 500, metric: 'bankone',
    text: (n) => 'Bank ' + n.toLocaleString() + ' at a single gate' },
  { id: 'mortar', tier: 2, per: false, base: 5,   step: 4,   metric: 'mortar', text: (n) => 'Blow up ' + n + ' obstacles with the mortar' },
  { id: 'magnet', tier: 2, per: false, base: 3,   step: 2,   metric: 'magnet', text: (n) => 'Use the magnet ' + n + ' times' },
  // the mission that teaches the whole system: distance is easy, distance
  // with the car intact is the actual game
  { id: 'clean', tier: 2, per: true,  base: 800, step: 300, metric: 'clean',  text: (n) => 'Reach ' + n + ' m above 80% condition' },
  { id: 'clean1k', tier: 2, per: true, base: 1000, step: 400, metric: 'clean1k',
    text: (n) => 'Drive ' + n.toLocaleString() + ' m without a single fault' },
];

function rollMissions(level, rnd) {
  // a mission that asks you to protect a meter the current ruleset does not
  // have is not a hard mission, it is a broken one
  const hasCond = rulesById(save.rules).condition;
  const ok = (m) => (hasCond || ['clean', 'fix'].indexOf(m.metric) < 0)
    && (unlocked('gear') || ['mortar', 'magnet'].indexOf(m.metric) < 0);
  const out = [];
  for (let t = 0; t < 3; t++) {
    const pool = MISSION_POOL.filter((m) => m.tier === t && ok(m));
    if (!pool.length) continue;
    const m = pool[Math.floor(rnd() * pool.length)];
    /* ENDOWED PROGRESS.

       Every bar opens partly filled. The car-wash field study is the cleanest
       result in this whole area: an 8-stamp blank card completed at 19%, a
       10-stamp card with 2 already stamped completed at 34% — for identical
       real effort. Nearly double, from a constant.

       So the goal is inflated by the same fraction it starts pre-filled: the
       work is unchanged and the bar is never at zero. */
    const goal = m.base + m.step * level;
    // at least one, always: floor() sends a goal of 3 to zero, and a bar that
    // opens empty is exactly the thing this is here to prevent
    const endow = Math.max(1, Math.round(goal * CFG.endow));
    out.push({ id: m.id, goal: goal + endow, progress: endow, done: false, tier: t });
  }
  return out;
}
const missionDef = (id) => MISSION_POOL.filter((m) => m.id === id)[0];

/* ------------------------------------------------------------ utils */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const smooth = (t) => t * t * (3 - 2 * t);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------ route */
function laneCountFor(z) {
  let n = 3;
  for (const s of LANE_STEPS) if (z >= s.at) n = s.n;
  return n;
}

function buildRoute(seed, order) {
  const rnd = mulberry32(seed);
  const segs = [];
  let z = 0, y = 0;
  const push = (type, len, dy, ripples, amp, extra) => {
    segs.push(Object.assign({ type, z0: z, len, y0: y, dy: dy || 0,
      ripples: ripples || 0, amp: amp || 0, biome: 0, lanes: 3 }, extra || {}));
    z += len; y += dy || 0;
  };
  push('flat', 520, 0);   // opening flat: grace period AND room for two easy patterns
  for (let i = 0; i < order.length; i++) {
    push('gate', 48, 0);
    if (order[i] === 'descent') {
      push('descent', 270 + Math.floor(rnd() * 120), -(30 + rnd() * 26),
           2 + Math.floor(rnd() * 3), 2.4 + rnd() * 1.6,
           { chase: i >= 4 && rnd() > 0.45,
             whoops: rnd() > 0.4 ? 0.45 + rnd() * 0.3 : 0 });
    } else {
      push('climb', 240 + Math.floor(rnd() * 90), 26 + rnd() * 22 + i * 2.2,
           1 + Math.floor(rnd() * 3), 1.8 + rnd() * 1.2);
    }
    push('gate', 48, 0);
    push('flat', 470 + Math.floor(rnd() * 230), 0);   // room for a full verse/chorus/rest phrase
  }
  push('gate', 48, 0);
  push('flat', 700, 0);
  for (const s of segs) {
    s.biome = Math.floor(s.z0 / 2100) % BIOMES.length;
    s.lanes = laneCountFor(s.z0);
  }
  return { segs, length: z, rnd, seed };
}

function segAt(route, z) {
  const s = route.segs;
  let lo = 0, hi = s.length - 1;
  if (z <= 0) return s[0];
  if (z >= route.length) return s[s.length - 1];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, g = s[mid];
    if (z < g.z0) hi = mid - 1;
    else if (z >= g.z0 + g.len) lo = mid + 1;
    else return g;
  }
  return s[s.length - 1];
}

function heightAt(route, z) {
  const g = segAt(route, z);
  if (g.type === 'flat' || g.type === 'gate') return g.y0;
  const u = clamp((z - g.z0) / g.len, 0, 1);
  let h = g.y0 + g.dy * smooth(u);
  if (g.ripples > 0) h += Math.sin(u * Math.PI * (2 * g.ripples)) * g.amp * Math.sin(Math.PI * u);
  // whoop strips: short-wavelength stutter bumps. They read as texture, but at
  // speed they toss the car — which is what keeps air control continuously live.
  if (g.whoops) h += Math.sin(z * 0.36) * g.whoops * Math.sin(Math.PI * u);
  return h;
}

function gradeAt(route, z) {
  const d = 1.2;
  return (heightAt(route, z + d) - heightAt(route, z - d)) / (2 * d);
}

function halfWidthAt(route, z) {
  const g = segAt(route, z);
  if (g.type !== 'gate') return g.lanes * CFG.laneW / 2;
  const prev = segAt(route, Math.max(0, g.z0 - 2));
  const next = segAt(route, g.z0 + g.len + 2);
  return lerp(prev.lanes, next.lanes, smooth(clamp((z - g.z0) / g.len, 0, 1))) * CFG.laneW / 2;
}

function findCrests(route) {
  const out = [];
  let prev = gradeAt(route, 1);
  for (let z = 3; z < route.length - 3; z += 1.5) {
    const g = gradeAt(route, z);
    if (prev > 0.012 && g <= 0.012) {
      // prominence filter: whoop micro-bumps are not crests. A real crest
      // stands well above the terrain around it.
      const h = heightAt(route, z);
      const prom = h - Math.min(heightAt(route, z - 12), heightAt(route, z + 12));
      if (prom > 1.2) out.push(z);
    }
    prev = g;
  }
  return out;
}

const TER_OUT = [0, 9, 34, 92], TER_D = [-0.06, -1.8, -5.4, -15];
function terrainNoise(z, kk, s) {
  return kk === 0 ? 0 : -Math.abs(Math.sin(z * 0.031 + kk * 2.3 + s)) * (0.4 + kk * 0.85);
}
function terrainYAt(x, z) {
  const y = heightAt(route, z), hw = halfWidthAt(route, z);
  const ax = Math.abs(x) - hw, s = x < 0 ? -1 : 1;
  if (ax <= 0) return y;
  for (let k = 0; k < TER_OUT.length - 1; k++) {
    if (ax >= TER_OUT[k] && ax <= TER_OUT[k + 1]) {
      const t = (ax - TER_OUT[k]) / (TER_OUT[k + 1] - TER_OUT[k]);
      return y + lerp(TER_D[k] + terrainNoise(z, k, s), TER_D[k + 1] + terrainNoise(z, k + 1, s), t);
    }
  }
  return y + TER_D[TER_D.length - 1];
}

/* ------------------------------------------------------------ validators */
function rebaseHeights(route) {
  let y = 0;
  for (const s of route.segs) { s.y0 = y; y += s.dy || 0; }
}

function simulateClimb(route, seg, entryM) {
  let M = entryM, z = seg.z0 - 6;
  const dt = 1 / 60, endZ = seg.z0 + seg.len;
  let guard = 0;
  while (z < endZ && guard++ < 200000) {
    const g = gradeAt(route, z), vRaw = M / CFG.speedK;
    let dM = CFG.engine * (g > 0.005 ? CFG.climbEngine : 1);
    dM -= CFG.gravK * Math.sin(Math.atan(g));
    dM -= CFG.dragK * vRaw * vRaw;
    M += dM * dt;
    if (M < 45 && g > 0.04) return { ok: false, spare: 0 };
    z += clamp(vRaw, CFG.vMin, CFG.vMax) * dt;
  }
  return { ok: true, spare: M / entryM };
}

const VALIDATOR_ENTRY = 205;

function validateClimbs(route) {
  let softened = 0, rejected = 0;
  for (const seg of route.segs) {
    if (seg.type !== 'climb') continue;
    let tries = 0, r = simulateClimb(route, seg, VALIDATOR_ENTRY);
    while ((!r.ok || r.spare < 1.05 * (45 / VALIDATOR_ENTRY)) && tries < 10) {
      seg.dy *= 0.90; seg.amp *= 0.86;
      rebaseHeights(route);
      tries++; softened++;
      r = simulateClimb(route, seg, VALIDATOR_ENTRY);
    }
    if (!r.ok) rejected++;
  }
  return { softened, rejected };
}

/* A car in a hop this close to the road (metres) still gets a kicker or ramp
   launch. An unkissed crest hop is long enough to still be airborne over one. */
const HOP_CATCH_H = 2.0;
const KICK_OFFSET = 6;                       // metres from kicker to near edge
const kickerZ = (c) => c.z - c.w / 2 - KICK_OFFSET;
const kickerVy = (g) => CFG.jumpV * 1.12 + Math.max(0, -g) * 14;

// ballistic reach from the kicker at a given entry momentum
function jumpReach(route, c, entryM) {
  const vy = kickerVy(gradeAt(route, kickerZ(c)));
  const v = clamp(entryM / CFG.speedK, CFG.vMin, CFG.vMax);
  return v * ((2 * vy) / CFG.gravity);
}

// a chasm is fair only if the kicker clears run-up PLUS width at the slowest
// momentum the preceding gate can produce. Narrow until it does; drop it if not.
function validateChasms(route, chasms) {
  let narrowed = 0;
  const keep = [];
  for (const c of chasms) {
    let tries = 0;
    while (tries < 20 && jumpReach(route, c, VALIDATOR_ENTRY) < KICK_OFFSET + c.w + 3) {
      c.w *= 0.88; tries++; narrowed++;
    }
    if (jumpReach(route, c, VALIDATOR_ENTRY) >= KICK_OFFSET + c.w + 3 && c.w > 3) keep.push(c);
  }
  chasms.length = 0;
  for (const c of keep) chasms.push(c);
  return narrowed;
}

/* ------------------------------------------------------------ patterns */
/* Frame-rate-independent exponential damping.

   `lerp(a, b, dt * k)` is the single most common frame-rate bug in games and
   this file was full of it. It applies the smoothing ONCE PER FRAME, so on a
   120 Hz phone every camera follow, every lane change and every pitch settle
   happens twice as fast as it does at 60, and at 30 Hz half as fast. The car
   literally handles differently depending on the panel.

   The correct form converges to the same place in the same amount of WALL
   TIME regardless of how many frames it took to get there. k is still "how
   snappy", so the old numbers carry over unchanged. */
const damp = (k, dt) => 1 - Math.exp(-k * dt);

/* Cheap smooth value noise in [-1,1]. Deterministic for a given (t, seed),
   which is what makes shake reproducible on a ghost replay — Math.random()
   would not be. Two octaves is plenty for a camera. */
function shakeNoise(t, seed) {
  const f = Math.sin(t * 1.0 + seed * 12.9898) * 0.6
          + Math.sin(t * 2.31 + seed * 78.233) * 0.3
          + Math.sin(t * 4.77 + seed * 43.758) * 0.1;
  return clamp(f, -1, 1);
}

/* One slider scales every motion effect that can make a player ill: shake,
   FOV kick, speed lines, screen warp. Particle streaks and audio pitch are
   left alone — they are the speed cues that do NOT cause sickness, so they
   should survive at zero. Up to a third of players are affected by motion
   sickness, and shake being trauma-SQUARED means 50% on the slider already
   cuts perceived shake to about a quarter. */
function motionScale() { return (save.motion === undefined ? 100 : save.motion) / 100; }

const laneX = (l, n) => ((n - 1) / 2 - l) * CFG.laneW;   // lane 0 = screen left
const mkBlock = (z, l) => ({ kind: 'block', z, lane: l, h: 1.7, len: 1.8 });
const mkBar = (z) => ({ kind: 'bar', z, lane: -99, h: 1.15, len: 2.2 });
const mkRamp = (z, l) => ({ kind: 'ramp', z, lane: l, h: 1.0, len: 5.0 });

function coinRun(out, z, lane, count, step, arc) {
  for (let i = 0; i < count; i++) {
    out.coins.push({ z: z + i * (step || 4), lane, taken: false,
      y: arc ? 0.95 + Math.sin((i / Math.max(1, count - 1)) * Math.PI) * 2.2 : 0.95 });
  }
}
function freeLane(blocked, n, rnd) {
  const opts = [];
  for (let l = 0; l < n; l++) if (blocked.indexOf(l) < 0) opts.push(l);
  return opts.length ? opts[Math.floor(rnd() * opts.length)] : 0;
}

/* Patterns place their obstacles at fixed internal offsets — 36 m between
   slalom blocks, 46 m across a funnel, and so on. Those numbers were chosen
   for a car doing 30 m/s. At 3x they describe a wall.

   So every pattern receives a STRETCH factor and multiplies its internal
   spacing by it. This is why a Rush Hour track reads as long sweeping
   stretches rather than the same track played at double time: the shapes are
   identical, the road between them is not. `len` stretches with them, so the
   phrase spacing downstream stays correct. */
const PATTERNS = [
  { id: 'single', tier: 0, len: 34, weight: 3, make: (z, n, rnd, out, st) => {
      const l = Math.floor(rnd() * n);
      out.obs.push(mkBlock(z, l));
      coinRun(out, z - 26 * st, freeLane([l], n, rnd), 6, 4); } },
  { id: 'pair', tier: 0, len: 40, weight: 3, make: (z, n, rnd, out, st) => {
      const a = Math.floor(rnd() * n); let b = Math.floor(rnd() * n);
      if (b === a) b = (a + 1) % n;
      out.obs.push(mkBlock(z, a), mkBlock(z, b));
      coinRun(out, z - 26 * st, freeLane([a, b], n, rnd), 6, 4); } },
  { id: 'bar', tier: 0, len: 40, weight: 2, isBar: true, make: (z, n, rnd, out, st) => {
      out.obs.push(mkBar(z));
      coinRun(out, z - 8 * st, Math.floor(rnd() * n), 5, 4, true); } },
  { id: 'slalom', tier: 1, len: 150, weight: 3, make: (z, n, rnd, out, st) => {
      let l = Math.floor(rnd() * n);
      for (let i = 0; i < 4; i++) {
        const zz = z + i * 36 * st;
        out.obs.push(mkBlock(zz, l));
        const nl = l === 0 ? 1 : l === n - 1 ? n - 2 : (rnd() > 0.5 ? l - 1 : l + 1);
        coinRun(out, zz - 12 * st, nl, 4, 4);
        l = nl;
      } } },
  { id: 'funnel', tier: 1, len: 96, weight: 2, make: (z, n, rnd, out, st) => {
      out.obs.push(mkBlock(z, 0), mkBlock(z, n - 1));
      const mid = Math.floor(n / 2);
      out.obs.push(mkBlock(z + 46 * st, mid));
      coinRun(out, z - 14 * st, mid, 5, 4);
      coinRun(out, z + 58 * st, mid === 0 ? 1 : mid - 1, 5, 4); } },
  { id: 'rampGap', tier: 1, len: 78, weight: 2, make: (z, n, rnd, out, st) => {
      const l = Math.floor(rnd() * n);
      out.obs.push(mkRamp(z, l));
      coinRun(out, z + 8 * st, l, 7, 4.5, true);
      out.obs.push(mkBlock(z + 56 * st, freeLane([l], n, rnd))); } },
  { id: 'traffic', tier: 2, len: 120, weight: 3, make: (z, n, rnd, out, st) => {
      const count = 2 + Math.floor(rnd() * 2), used = [];
      for (let i = 0; i < count; i++) {
        let l = Math.floor(rnd() * n);
        if (used.indexOf(l) >= 0) l = (l + 1) % n;
        used.push(l);
        out.obs.push({ kind: 'traffic', z: z + i * 40 * st, lane: l, h: 1.9, len: 4.4,
          vz: 8 + rnd() * 7 });
      }
      coinRun(out, z - 20 * st, freeLane(used, n, rnd), 8, 4); } },
  { id: 'drifter', tier: 2, len: 92, weight: 2, make: (z, n, rnd, out, st) => {
      out.obs.push({ kind: 'drifter', z, lane: 0, h: 1.7, len: 2.0,
        from: 0, to: n - 1, phase: rnd() * 6.28, rate: 0.55 + rnd() * 0.35 });
      out.obs.push(mkBlock(z + 54 * st, Math.floor(rnd() * n)));
      coinRun(out, z + 14 * st, Math.floor(n / 2), 6, 4); } },
  { id: 'roller', tier: 2, len: 112, weight: 2, make: (z, n, rnd, out, st) => {
      const l = Math.floor(rnd() * n);
      out.obs.push({ kind: 'roller', z: z + 92 * st, lane: l, h: 2.4, len: 3.0, vz: -16 - rnd() * 8 });
      coinRun(out, z, freeLane([l], n, rnd), 7, 4); } },
  { id: 'gauntlet', tier: 3, len: 150, weight: 3, make: (z, n, rnd, out, st) => {
      for (let i = 0; i < 3; i++) {
        const blocked = [], want = Math.min(n - 1, 2 + (i > 1 ? 1 : 0));
        while (blocked.length < want) {
          const l = Math.floor(rnd() * n);
          if (blocked.indexOf(l) < 0) blocked.push(l);
        }
        for (const l of blocked) out.obs.push(mkBlock(z + i * 48 * st, l));
        coinRun(out, z + i * 48 * st - 14, freeLane(blocked, n, rnd), 4, 4);
      } } },
  { id: 'pinch', tier: 3, len: 106, weight: 2, make: (z, n, rnd, out, st) => {
      out.obs.push({ kind: 'drifter', z, lane: 0, h: 1.7, len: 2.0,
        from: 0, to: Math.floor(n / 2), phase: 0, rate: 0.6 });
      out.obs.push({ kind: 'drifter', z: z + 6 * st, lane: n - 1, h: 1.7, len: 2.0,
        from: n - 1, to: Math.ceil(n / 2), phase: 0, rate: 0.6 });
      coinRun(out, z + 44 * st, Math.floor(n / 2), 6, 4); } },
  { id: 'barTraffic', tier: 3, len: 156, weight: 2, isBar: true, make: (z, n, rnd, out, st) => {
      out.obs.push(mkBar(z));
      coinRun(out, z - 8 * st, Math.floor(rnd() * n), 5, 4, true);
      const l = Math.floor(rnd() * n);
      out.obs.push({ kind: 'traffic', z: z + 70 * st, lane: l, h: 1.9, len: 4.4, vz: 10 });
      out.obs.push({ kind: 'traffic', z: z + 120 * st, lane: (l + 1) % n, h: 1.9, len: 4.4, vz: 12 }); } },
];

/* Difficulty tier by distance — and, in the fast ruleset, by RAMP.

   Fairness forces long gaps at 3x: the sight rule alone needs 103 m between
   decisions, which is about 1.1 seconds of thinking time at 330 km/h. That is
   correct and non-negotiable, but it means a high-ramp track hands out FEWER
   decisions than a slow one. If each of those decisions is no harder, the fast
   mode ends up emptier than the slow one, which is exactly backwards.

   So the answer to "fewer decisions" is "harder decisions", not "more of
   them". Ramp buys a tier. */
const tierFor = (z) => {
  const base = z < 500 ? 0 : z < 1400 ? 1 : z < 2800 ? 2 : 3;
  const bonus = Math.floor((rampAt(z) - 1) * 1.2);
  return clamp(base + bonus, 0, 3);
};
/* ============================================================ RULESETS
   Two games in one app, and the difference is not cosmetic — it reaches all
   the way down into world generation, which is why the world is rebuilt when
   you switch.

     RUSH HOUR      speed climbs without limit toward 3x, condition is off,
                    any contact is fatal. Pure reflex.
     SURVIVAL DRIVE speed is capped, the car wears out, a clip costs you a
                    fifth of it. Tactical.

   The whole reason this is hard: EVERY FAIRNESS GUARANTEE IN THIS FILE IS
   DERIVED FROM THE FASTEST THE WORLD CAN LEGALLY MOVE. Ramp the speed without
   re-deriving them and the sight rule quietly becomes a lie at exactly the
   moment the game gets exciting. So the generator is told which ruleset it is
   building for, and the spacing falls out of that. */
const RULES = {
  survival: { id: 'survival', name: 'SURVIVAL DRIVE', rampMax: 1.0, rampTo: 1,
    condition: true, clips: true,
    blurb: 'Speed is capped. The car wears out. Look after it or walk home.' },
  rush: { id: 'rush', name: 'RUSH HOUR', rampMax: 3.0, rampTo: 9000,
    condition: false, clips: false,
    blurb: 'Faster and faster, forever. One touch and it is over.' },
};
// the ruleset the CURRENT world was generated for. Reading the live ruleset
// here instead would let a mode switch silently invalidate the spacing that
// is already baked into the track.
let genRules = RULES.survival;
const rulesById = (id) => RULES[id] || RULES.survival;

/* The ramp. Distance-driven rather than time-driven so that a good player and
   a lucky one hit the same speed at the same point on the track — which is
   what makes a leaderboard mean anything. */
function rampAt(z, r) {
  const rr = r || genRules;
  if (rr.rampMax <= 1) return 1;
  return 1 + clamp(z / rr.rampTo, 0, 1) * (rr.rampMax - 1);
}
function rampNow() { return rampAt(S.z, rulesById(S.rules)); }

/* The fastest the world can possibly move past the player at z. Everything
   below — sight gaps, jump arcs, lane reachability — is derived from this one
   number, so there is exactly one place to be wrong. */
function maxFlatSpeedAt(z) {
  const cruise = 190 + Math.min(120, z * 0.022);
  const base = clamp((cruise + 90) / CFG.speedK, CFG.vMin, CFG.vMax);
  return base * rampAt(z);
}

/* How far you travel while airborne on a normal jump, at that speed. This is
   the one that bites at 3x: the jump arc is a fixed 0.74 SECONDS, so it grows
   from ~23 m of track at base speed to ~93 m at full ramp. Spacing that
   ignores it lets the generator put a barrier and a block close enough
   together that you clear the first and land on the second with no input that
   could have saved you. */
function jumpArcAt(z) {
  return maxFlatSpeedAt(z) * (2 * CFG.jumpV / CFG.gravity);
}

/* How long a lane change takes at z, in metres of track.
   Steering is exponential damping, so closing a gap of d to within a
   tolerance takes ln(d/tol)/k seconds — logarithmic in distance, which is why
   a four-lane sweep costs only about twice a one-lane hop rather than four
   times. `tol` is how close to the lane centre you must be to be clear of an
   obstacle box sitting in the next lane. */
function laneMovePenalty(z, lanes) {
  const tol = 0.6;
  const far = Math.max(1, lanes - 1) * CFG.laneW;
  const k = CFG.laneRate || 11;
  const secs = Math.log(Math.max(2, far / tol)) / k;
  return secs * maxFlatSpeedAt(z);
}
/* ============================================================ DEATH TRAPS
   The sight rule proves you can SEE the next obstacle in time. It does not
   prove you can GET PAST it, and at 3x speed those are very different claims.

   The trap this catches: cluster A blocks lanes 0 and 1, cluster B blocks
   lanes 1 and 2, and the gap between them is shorter than the time it takes
   to cross from lane 2 to lane 0. Every individual pattern is fair. The
   sequence is not, and no input the player could have made would have saved
   them.

   So walk the whole route as a reachability graph: from every lane that is
   survivable in cluster A, which lanes are survivable in cluster B, and is
   there enough road between them to actually make the move? If no path
   exists, the route is unfair and the generator has to widen the gap. */
/* Two obstacles are ONE decision if they arrive close enough together that no
   human could act between them. That is a window in TIME, not in metres — 17 m
   apart is half a second at base speed and an eighth of a second at 3x. Fixing
   the window at 14 m made the validator split a single pinch pattern into two
   decision points and report a sight violation on track that reads, correctly,
   as one obstacle. */
function clusterWindow(z) { return Math.max(14, maxFlatSpeedAt(z) * 0.35); }

function clusterObstacles(obs) {
  const solid = obs.filter((o) =>
    ['block', 'drifter', 'roller', 'traffic'].indexOf(o.kind) >= 0)
    .sort((a, b) => a.z - b.z);
  const out = [];
  for (const o of solid) {
    const last = out[out.length - 1];
    if (last && o.z - last.z0 < clusterWindow(o.z)) {
      last.items.push(o); last.z1 = Math.max(last.z1, o.z);
    }
    else out.push({ z0: o.z, z1: o.z, items: [o] });
  }
  return out;
}

// which lanes you can be in and live, for one cluster
/* Which lanes you can be in and live.

   A drifter is deliberately NOT counted as blocking its whole sweep. It is one
   car wide and it is visible: at the moment you arrive it occupies exactly one
   lane, and reading which one is the challenge the obstacle exists to pose.
   Counting the sweep as a wall made the validator report death traps on
   perfectly fair track — the first version of this function failed six
   clusters per route for exactly that reason.

   Static obstacles are what can actually seal the road. */
function freeLanes(cluster, lanes) {
  const blocked = new Set();
  let drifters = 0;
  for (const o of cluster.items) {
    if (o.kind === 'drifter') { drifters++; continue; }
    blocked.add(o.lane);
  }
  const free = [];
  for (let l = 0; l < lanes; l++) if (!blocked.has(l)) free.push(l);
  // two drifters sweeping the same stretch CAN seal it between them, so that
  // is the one drifter case worth failing on
  if (drifters >= 2 && free.length < 2) return [];
  return free;
}

function validateReach(route, obs) {
  const clusters = clusterObstacles(obs);
  const bad = [];
  let prev = null;
  for (const c of clusters) {
    const seg = segAt(route, c.z0);
    if (seg.type !== 'flat') { prev = null; continue; }
    const free = freeLanes(c, seg.lanes);
    if (!free.length) {
      bad.push({ z: Math.round(c.z0), why: 'no free lane' });
      prev = null; continue;
    }
    if (prev) {
      const gap = c.z0 - prev.z1;
      if (gap < 240) {                       // beyond that there is always time
        // the cheapest legal move between the two sets of survivable lanes
        let bestHops = 99;
        for (const a of prev.free) for (const b of free) {
          bestHops = Math.min(bestHops, Math.abs(a - b));
        }
        if (bestHops > 0) {
          const k = CFG.laneRate || 11;
          const secs = Math.log(Math.max(2, (bestHops * CFG.laneW) / 0.6)) / k;
          const need = secs * maxFlatSpeedAt(prev.z1) + 6;
          if (gap < need) {
            bad.push({ z: Math.round(c.z0), gap: Math.round(gap),
              need: Math.round(need), hops: bestHops });
          }
        }
      }
    }
    prev = { z1: c.z1, free };
  }
  return bad;
}

function validateSightRule(obs) {
  const pts = obs.filter((o) => ['block', 'drifter', 'roller', 'traffic'].indexOf(o.kind) >= 0)
    .map((o) => o.z).sort((a, b) => a - b);
  const clusters = [];
  for (const z of pts) {
    if (clusters.length && z - clusters[clusters.length - 1] < clusterWindow(z)) continue;
    clusters.push(z);
  }
  const v = [];
  for (let i = 1; i < clusters.length; i++) {
    const gap = clusters[i] - clusters[i - 1];
    if (gap > 200) continue;
    const need = 1.6 * maxFlatSpeedAt(clusters[i - 1]) * 0.55;
    if (gap < need) v.push({ z: Math.round(clusters[i]), gap: Math.round(gap), need: Math.round(need) });
  }
  return v;
}
/* The sight rule, plus the two things it does not cover on its own.

   `1.6 x speed x 0.55 s` is the reaction budget: how much road you must be
   able to see before the next decision. On top of that, the gap must also be
   long enough to LAND a jump in and long enough to CROSS the road in — both
   of which scale with speed, and neither of which the reaction budget knows
   about. Taking the max of the three is what keeps the track fair as the ramp
   climbs, and it is why a 3x track reads as long sweeping stretches rather
   than as the same track played at double time. */
function sightGap(z, lanes) {
  const react = 1.6 * maxFlatSpeedAt(z) * 0.55 + 7;
  const cross = laneMovePenalty(z, lanes || 3) + 10;
  return Math.max(react, cross);
}
function barGap(z, lanes) {
  return Math.max(sightGap(z, lanes), jumpArcAt(z) + 14);
}

function pickPattern(rnd, tier, exclude, z, patternIdx, lastBarZ) {
  const pool = PATTERNS.filter((p) => {
    if (p.tier > tier) return false;
    if (p.isBar && (patternIdx < 3 || z - lastBarZ < 210)) return false;
    return true;
  });
  const fresh = pool.filter((p) => exclude.indexOf(p.id) < 0);
  const choices = fresh.length ? fresh : pool;
  let total = 0;
  for (const p of choices) total += p.weight;
  let r = rnd() * total, pick = choices[0];
  for (const p of choices) { r -= p.weight; if (r <= 0) { pick = p; break; } }
  return pick;
}

/* Level pacing, from the endless-runner DDA research: a level reads best as
   verse -> chorus -> chorus -> rest. Two findings drove this rewrite.

   1. The chorus is REPEATED. A pattern you only ever see once cannot be
      learned; seeing it twice in a row turns a death into a lesson. This
      directly reverses the no-repeat rule from the previous build, which
      bought variety at the cost of masteries.
   2. The rest is a chunk "where no actions are required". It is not dead time
      — it is where the coins and the drone pickups live, so recovery and
      income are the same beat.                                              */
function buildFlatContent(route) {
  const rnd = route.rnd;
  const out = { obs: [], coins: [], jets: [], fixes: [], phrases: [] };
  let patternIdx = 0, lastBarZ = -999;
  const recentChorus = [];

  for (const g of route.segs) {
    if (g.type !== 'flat') continue;
    let z = g.z0 + (g.z0 === 0 ? 230 : 56);
    const end = g.z0 + g.len - 44;

    while (end - z > 110 + sightGap(z, g.lanes)) {
      const tier = tierFor(z);
      const phraseStart = z;
      const plan = { z0: phraseStart, verse: null, chorus: null, reps: 0 };

      // --- VERSE: a gentler setup, one tier below the peak
      const verse = pickPattern(rnd, Math.max(0, tier - 1), recentChorus, z, patternIdx, lastBarZ);
      const st = clamp(rampAt(z), 1, 3);
      if (z + verse.len * st > end - 60) break;
      verse.make(z, g.lanes, rnd, out, st);
      verse.used = (verse.used || 0) + 1;
      plan.verse = verse.id;
      if (verse.isBar) lastBarZ = z;
      patternIdx++;
      // a jump-forcing pattern needs the landing room, not just the reading room
      z += verse.len * st + (verse.isBar ? barGap(z, g.lanes) : sightGap(z, g.lanes)) + rnd() * 12;

      // --- CHORUS: the demanding phrase, repeated so it can be learned
      const chorus = pickPattern(rnd, tier, recentChorus.concat([verse.id]), z, patternIdx, lastBarZ);
      const wantReps = tier >= 1 ? 2 : 1;
      for (let r = 0; r < wantReps; r++) {
        const cst = clamp(rampAt(z), 1, 3);
        if (z + chorus.len * cst > end - 55) break;
        chorus.make(z, g.lanes, rnd, out, cst);
        chorus.used = (chorus.used || 0) + 1;
        plan.chorus = chorus.id; plan.reps++;
        if (chorus.isBar) lastBarZ = z;
        patternIdx++;
        z += chorus.len * cst + (chorus.isBar ? barGap(z, g.lanes) : sightGap(z, g.lanes)) + rnd() * 12;
      }
      recentChorus.push(chorus.id);
      if (recentChorus.length > 2) recentChorus.shift();

      // --- REST: no actions required, and paid for. always happens.
      // the rest beat is measured in SECONDS of relief, not metres, or a 3x
      // track gives the player a breather that lasts under two of them
      const restM = (56 + rnd() * 32) * clamp(rampAt(z), 1, 3);
      const rest = clamp(restM, 45, Math.max(45, end - z));
      coinRun(out, z + 10, Math.floor(rnd() * g.lanes), 9, 4.6);
      plan.restAt = z; plan.restLen = rest;
      out.phrases.push(plan);
      z += rest;
    }

    // one toolbox per flat, sitting in the REST beat so repairing is never a
    // choice between your car and your line. Placed late in the segment: you
    // arrive at it having already paid for the segment's mistakes.
    if (g.z0 > 300) {
      // hashed from the segment start rather than drawn from `rnd`: pulling one
      // extra number here re-rolls every generator that runs after this one,
      // which silently deleted a chasm from THE WALL the first time it was
      // written. New content must never perturb an existing random stream.
      const h = Math.abs(Math.sin(g.z0 * 12.9898) * 43758.5453);
      out.fixes.push({ z: g.z0 + g.len * 0.72, lane: Math.floor(h % g.lanes), taken: false });
    }

    // one lift-drone pod per long flat, with a sky coin trail above the road.
    // the trail is always visible — it advertises the mechanic before you own it.
    if (g.len > 380 && g.z0 > 300) {
      const jz = g.z0 + g.len * 0.30;
      const lane = Math.floor(rnd() * g.lanes);
      out.jets.push({ z: jz, lane, taken: false });
      for (let i = 0; i < 26; i++) {
        out.coins.push({ z: jz + 60 + i * 7, lane: Math.floor(rnd() * g.lanes),
          taken: false, sky: true, y: CFG.jetHeight });
      }
    }
  }
  return out;
}

function buildGradeContent(route, crests) {
  const rnd = route.rnd;
  const rocks = [], boosts = [], markers = [], chasms = [], chasers = [], ramps = [];
  const fallers = [], arches = [], walls = [];
  for (const cz of crests) {
    const seg = segAt(route, cz);
    if (seg.type === 'flat' || seg.type === 'gate') continue;
    markers.push({ z: cz - 26, crest: cz });
  }
  for (const seg of route.segs) {
    if (seg.type !== 'descent' && seg.type !== 'climb') continue;
    for (let i = 0, n = 1 + Math.floor(rnd() * 2); i < n; i++) {
      boosts.push({ z: seg.z0 + 50 + rnd() * (seg.len - 100), taken: false });
    }
    const nRock = seg.type === 'descent' ? 2 + Math.floor(rnd() * 3) : 1 + Math.floor(rnd() * 2);
    for (let i = 0; i < nRock; i++) {
      rocks.push({ z: seg.z0 + 60 + rnd() * (seg.len - 120), hit: false,
        r: 0.8 + rnd() * 0.7, off: (rnd() - 0.5) * 3.2 });
    }
    if (seg.type === 'descent' && seg.len > 260 && rnd() > 0.28) {
      chasms.push({ z: seg.z0 + seg.len * (0.45 + rnd() * 0.2), w: 9 + rnd() * 7 });
    }
    // launch ramps: real airtime, so the air-control skill has somewhere to
    // live. Placed clear of chasm kickers so the two never collide.
    if (seg.type === 'descent' && seg.len > 240) {
      const rz = seg.z0 + seg.len * (0.18 + rnd() * 0.18);
      ramps.push({ z: rz, h: 1.5 + rnd() * 0.6, used: false });
    }
    // fallers: the dino-game moment. A boulder drops onto a marked point with
    // a 1.25 s shadow-and-whistle telegraph. Maintaining current speed puts you
    // exactly under it — the player MUST act (brake or floor it).
    const nFall = seg.type === 'descent' ? 1 + Math.floor(rnd() * 2) : Math.floor(rnd() * 2);
    for (let i = 0; i < nFall; i++) {
      fallers.push({ z: seg.z0 + 70 + rnd() * (seg.len - 140), state: 'idle',
        t: 0, r: 1.6 + rnd() * 0.5 });
    }
    // overhangs: a rock arch you must be GROUNDED to pass. Punishes blind
    // redlining over bumps; rewards reading the road. The anti-air hazard.
    if (rnd() > 0.35) {
      arches.push({ z: seg.z0 + 80 + rnd() * (seg.len - 160), gap: 2.6 });
    }
    // speed walls: cracked barriers that shatter above a momentum threshold.
    // The wall glows green when you have enough — the wall IS the UI.
    if (seg.type === 'climb' && rnd() > 0.4) {
      walls.push({ z: seg.z0 + seg.len * (0.25 + rnd() * 0.3),
        need: 150, broken: false });
    }
    if (seg.chase) chasers.push({ seg, z: seg.z0 - 30, active: false });
  }
  return { rocks, boosts, markers, chasms, chasers, ramps, fallers, arches, walls };
}

/* ==================================================================
   RENDERING
   ================================================================== */
let renderer, scene, camera, sunLight, hemiLight, skyMesh, skyMat;
let route, crests, flatContent, gradeContent, flyContent, validation;
let glider = null;
let carGroup, wheelHubs = [], carShadow, brakeLights = [], headBeams = [];
let worldGroup, earthWall, rails, coinMesh, blockMesh, blockBand, terrainNear, terrainFar;
let dust, sparks, coinBurst, smoke;
let dressChunks = [];
let jetRig = null, jetRotors = [];
let ghostCar = null;
// things on the camera's side of the road that would stand between the player
// and their own car once the view goes side-on
let nearOccluders = [];
const CHUNK = 320;

function inChasm(z) {
  for (const c of gradeContent.chasms) if (Math.abs(z - c.z) < c.w / 2) return c;
  return null;
}

/* -------- procedural textures -------- */
function noiseTexture(size, base, spread, blotches) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = clamp(base + (Math.random() - 0.5) * spread, 0, 255) | 0;
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  for (let i = 0; i < (blotches || 0); i++) {
    const x = Math.random() * size, y = Math.random() * size, r = 6 + Math.random() * 34;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, Math.random() > 0.5 ? 'rgba(0,0,0,0.22)' : 'rgba(255,255,255,0.16)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function softSprite(inner, outer) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, inner); g.addColorStop(0.5, outer); g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(cv);
}

/* -------- sky -------- */
const SKY_VERT = `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAG = `
precision highp float;
uniform vec3 uTop, uMid, uLow, uSun, uSunDir;
uniform float uCloud, uTime;
varying vec3 vDir;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 col = mix(uLow, uMid, smoothstep(0.46, 0.63, h));
  col = mix(col, uTop, smoothstep(0.60, 0.97, h));

  vec3 sd = normalize(uSunDir);
  float s = max(dot(d, sd), 0.0);
  col += uSun * pow(s, 1200.0) * 6.0;
  col += uSun * pow(s, 14.0) * 0.30;
  col += uSun * pow(s, 3.0) * 0.06;

  if (d.y > 0.005) {
    vec2 uv = d.xz / (d.y + 0.30) * 0.5 + vec2(uTime * 0.0035, uTime * 0.0016);
    float c = fbm(uv * 1.5);
    float cover = smoothstep(0.50 - uCloud * 0.30, 0.90, c);
    cover *= smoothstep(0.005, 0.26, d.y) * uCloud;
    float lit = smoothstep(0.35, 0.95, fbm(uv * 1.5 + sd.xz * 0.35));
    vec3 cc = mix(uTop * 0.85, uSun * 1.05, lit * 0.75);
    col = mix(col, cc, clamp(cover, 0.0, 1.0));
  }
  gl_FragColor = vec4(col, 1.0);
}`;

function makeSky() {
  skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uTop: { value: new THREE.Color() }, uMid: { value: new THREE.Color() },
      uLow: { value: new THREE.Color() }, uSun: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uCloud: { value: 0.5 }, uTime: { value: 0 },
    },
    vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), skyMat);
  m.frustumCulled = false;
  m.renderOrder = -1000;
  return m;
}

function applyBiomeToSky(b, u) {
  u.uTop.value.setHex(b.skyTop).convertSRGBToLinear();
  u.uMid.value.setHex(b.skyMid).convertSRGBToLinear();
  u.uLow.value.setHex(b.skyLow).convertSRGBToLinear();
  u.uSun.value.setHex(b.sunCol).convertSRGBToLinear();
  u.uSunDir.value.set(b.sunDir[0], b.sunDir[1], b.sunDir[2]).normalize();
  u.uCloud.value = b.cloud;
}

function buildEnvMaps() {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const maps = BIOMES.map((b) => {
    const s = new THREE.Scene();
    const mat = skyMat.clone();
    mat.uniforms = THREE.UniformsUtils.clone(skyMat.uniforms);
    applyBiomeToSky(b, mat.uniforms);
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mat);
    mesh.frustumCulled = false;
    s.add(mesh);
    const rt = pmrem.fromScene(s, 0, 0.1, 100);
    mesh.geometry.dispose(); mat.dispose();
    return rt.texture;
  });
  pmrem.dispose();
  return maps;
}

/* -------- world geometry -------- */
function buildRoadGeometry() {
  const step = 3.0, n = Math.floor(route.length / step) + 1;
  const pos = [], idx = [], col = [], uv = [];
  for (let i = 0; i < n; i++) {
    const z = i * step, y = heightAt(route, z), hw = halfWidthAt(route, z);
    const g = segAt(route, z), bio = BIOMES[g.biome];
    const c = g.type === 'gate'
      ? new THREE.Color(PAL.gate).lerp(new THREE.Color(bio.road), 0.45)
      : new THREE.Color(bio.road);
    c.convertSRGBToLinear();
    pos.push(-hw, y, z, hw, y, z);
    col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    uv.push(0, z * 0.11, 1, z * 0.11);
  }
  for (let i = 0; i < n - 1; i++) {
    if (inChasm(i * step) || inChasm((i + 1) * step)) continue;
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx); geo.computeVertexNormals();
  return geo;
}

function buildTerrainGeometry() {
  const step = 6.0, n = Math.floor(route.length / step) + 1;
  const pos = [], idx = [], far = [], col = [];
  const cols = TER_OUT.length * 2;
  for (let i = 0; i < n; i++) {
    const z = i * step, y = heightAt(route, z), hw = halfWidthAt(route, z);
    const bio = BIOMES[segAt(route, z).biome];
    const cHi = new THREE.Color(bio.ground).convertSRGBToLinear();
    const cLo = new THREE.Color(bio.groundLo).convertSRGBToLinear();
    for (let s = -1; s <= 1; s += 2) {
      for (let k = 0; k < TER_OUT.length; k++) {
        const kk = s < 0 ? TER_OUT.length - 1 - k : k;
        pos.push(s * (hw + TER_OUT[kk]), y + TER_D[kk] + terrainNoise(z, kk, s), z);
        const c = cHi.clone().lerp(cLo, kk / (TER_OUT.length - 1));
        col.push(c.r, c.g, c.b);
      }
    }
    if (i < n - 1) {
      const a = i * cols, b = (i + 1) * cols;
      // k < 3 is the apron on the camera's side in profile view. It is split
      // into its own mesh so the grade camera can drop it: with the near apron
      // gone the road sits on the cut earth wall, and the hill finally reads
      // as a SILHOUETTE against the sky instead of a ribbon across a field.
      for (let k = 0; k < cols - 1; k++) {
        (k < 3 ? idx : far).push(a + k, b + k, a + k + 1, a + k + 1, b + k, b + k + 1);
      }
    }
  }
  const posAttr = new THREE.Float32BufferAttribute(pos, 3);
  const colAttr = new THREE.Float32BufferAttribute(col, 3);
  const mk = (index) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', posAttr);       // one vertex buffer, two indices
    g.setAttribute('color', colAttr);
    g.setIndex(index); g.computeVertexNormals();
    return g;
  };
  return { near: mk(idx), far: mk(far) };
}

/* The cut face under the road, and — in profile view, with the near apron
   hidden — the entire bottom half of the screen. It faces away from the sun,
   so lit it renders as a black void. Unlit with a banded gradient instead:
   a bright topsoil lip that draws the road's edge, then rock falling off into
   shadow. This is the mass the hill's silhouette is cut out of. */
const WALL_BANDS = [
  { d: 0.00, m: 1.30 },     // topsoil lip — the line your eye follows
  { d: 1.30, m: 0.96 },
  { d: 4.20, m: 0.76 },
  { d: 16.0, m: 0.56 },
  { d: 60.0, m: 0.40 },
];
function buildEarthWall() {
  const step = 4.0, n = Math.floor(route.length / step) + 1;
  const B = WALL_BANDS.length;
  const pos = [], idx = [], col = [];
  for (let i = 0; i < n; i++) {
    const z = i * step, y = heightAt(route, z), hw = halfWidthAt(route, z);
    const c = new THREE.Color(BIOMES[segAt(route, z).biome].earth).convertSRGBToLinear();
    // a little vertical wobble so the strata do not read as printed stripes
    const w = Math.sin(z * 0.07) * 0.5 + Math.sin(z * 0.021) * 1.1;
    for (let k = 0; k < B; k++) {
      const b = WALL_BANDS[k];
      pos.push(-hw - 0.5, y + 0.02 - b.d - (k ? w * (0.3 + k * 0.25) : 0), z);
      col.push(c.r * b.m, c.g * b.m, c.b * b.m);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (inChasm(i * step) || inChasm((i + 1) * step)) continue;
    const a = i * B, b2 = (i + 1) * B;
    for (let k = 0; k < B - 1; k++) idx.push(a + k, b2 + k, a + k + 1, a + k + 1, b2 + k, b2 + k + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.DoubleSide, fog: true }));
  m.renderOrder = -1;
  return m;
}

// long jagged silhouettes far out on both sides — cheap, large depth cue
function buildDistantRidges() {
  const g = new THREE.Group();
  for (const side of [-1, 1]) {
    for (const spec of [[210, 34, 0.58], [330, 62, 0.36]]) {
      const dist = spec[0], height = spec[1], shade = spec[2];
      const step = 60, n = Math.floor(route.length / step) + 2;
      const pos = [], idx = [], col = [];
      for (let i = 0; i < n; i++) {
        const z = i * step;
        const zc = Math.min(z, route.length - 1);
        const base = heightAt(route, zc) - 26;
        const jag = (Math.sin(z * 0.0042 + side * 2.1 + dist) * 0.5 + 0.5)
                  * (Math.sin(z * 0.011 + dist) * 0.35 + 0.65);
        const bio = BIOMES[segAt(route, zc).biome];
        const c = new THREE.Color(bio.groundLo).convertSRGBToLinear().multiplyScalar(shade);
        pos.push(side * dist, base, z, side * dist, base + height * (0.45 + jag * 0.85), z);
        col.push(c.r * 0.8, c.g * 0.8, c.b * 0.88, c.r, c.g, c.b);
        if (i < n - 1) {
          const a = i * 2;
          if (side > 0) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      geo.setIndex(idx); geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, fog: true }));
      m.renderOrder = -900;
      g.add(m);
    }
  }
  return g;
}

function buildLaneMarkings() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: PAL.lane, roughness: 0.75, metalness: 0.0,
    emissive: new THREE.Color(PAL.lane), emissiveIntensity: 0.06,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const dash = new THREE.PlaneGeometry(0.18, 3.4);
  const edge = new THREE.PlaneGeometry(0.24, 7.0);
  for (const s of route.segs) {
    if (s.type !== 'flat') continue;
    for (let z = s.z0 + 2; z < s.z0 + s.len; z += 8) {
      const y = heightAt(route, z) + 0.035, hw = s.lanes * CFG.laneW / 2;
      for (let i = 1; i < s.lanes; i++) {
        const m = new THREE.Mesh(dash, mat);
        m.rotation.x = -Math.PI / 2;
        m.position.set(laneX(i, s.lanes) - CFG.laneW / 2, y, z);
        g.add(m);
      }
      for (const sx of [-hw + 0.4, hw - 0.4]) {
        const m = new THREE.Mesh(edge, mat);
        m.rotation.x = -Math.PI / 2;
        m.position.set(sx, y, z + 2);
        g.add(m);
      }
    }
  }
  return g;
}

/* ============================================================ THE FAST LINE

   A glowing strip down the centre of the lane the car is in. Holding it pays
   a continuous score bonus, so this ribbon is the visible form of a decision
   the player makes every metre.

   Why it exists: at full ramp the sight rule FORCES roughly 103 m between
   obstacles, which means Rush Hour — the fast mode — hands the player FEWER
   decisions than the slow one. Adding obstacles is not available; fairness
   forbids it. So the fix is a decision with no reaction requirement at all,
   only a precision requirement. It costs exactly zero of the spacing budget,
   cannot violate the sight rule, and is worth most exactly where the road is
   emptiest.

   One mesh, moved and faded per frame rather than rebuilt — this runs at
   120 Hz and the budget is a hundred draw calls for the whole game. */
let lineRibbon = null;
function buildFastLine() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    color: 0x2FD3E2, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const geo = new THREE.PlaneGeometry(0.34, 118);
  // taper the far end to nothing so the ribbon reads as a lane of light
  // rather than a slab that ends abruptly in mid-air
  const pos = geo.attributes.position, col = [];
  for (let i = 0; i < pos.count; i++) {
    const t = clamp((pos.getY(i) + 59) / 118, 0, 1);
    const a = 1 - t * t;
    col.push(a, a, a);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  mat.vertexColors = true;
  const m = new THREE.Mesh(geo, mat);
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = 2;
  g.add(m);
  lineRibbon = { group: g, mesh: m, mat };
  g.visible = false;
  return g;
}
function updateFastLine(dt) {
  if (!lineRibbon) return;
  const on = S.mode === 'flat' && !S.atTitle && S.mode !== 'dead';
  lineRibbon.group.visible = on;
  if (!on) return;
  const li = clamp(Math.round((S.lanes - 1) / 2 - S.x / CFG.laneW), 0, S.lanes - 1);
  const lx = laneX(li, S.lanes);
  lineRibbon.mesh.position.set(lx, heightAt(route, S.z + 56) + 0.05, S.z + 56);
  // brightness IS the feedback: it says "you are being paid right now", which
  // is the only thing the player needs to know about it
  const want = 0.07 + S.line * 0.34;
  lineRibbon.mat.opacity = lerp(lineRibbon.mat.opacity, want, damp(8, dt));
  const w = 0.34 + S.line * 0.42;
  lineRibbon.mesh.scale.x = lerp(lineRibbon.mesh.scale.x || 1, w / 0.34, damp(8, dt));
}

function buildShoulders() {
  const near = new THREE.Group(), far = new THREE.Group();
  const postG = new THREE.BoxGeometry(0.34, 1.0, 0.34);
  const railG = new THREE.BoxGeometry(0.22, 0.42, 7.0);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x3A3E40, roughness: 0.8, metalness: 0.3 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0xA8ADA9, roughness: 0.42, metalness: 0.72 });
  const reflG = new THREE.BoxGeometry(0.1, 0.16, 0.1);
  const reflMat = new THREE.MeshStandardMaterial({
    color: 0xFF6A3A, emissive: 0xFF4A18, emissiveIntensity: 1.6, roughness: 0.5 });
  for (let z = 4; z < route.length; z += 7) {
    const sg = segAt(route, z);
    if (sg.type === 'gate' || inChasm(z)) continue;
    const y = heightAt(route, z), hw = halfWidthAt(route, z);
    for (const side of [-1, 1]) {
      const grp = new THREE.Group();
      const p = new THREE.Mesh(postG, postMat);
      p.position.set(side * (hw + 0.55), y + 0.5, z); p.castShadow = true; grp.add(p);
      const r = new THREE.Mesh(railG, railMat);
      r.position.set(side * (hw + 0.55), y + 0.85, z); r.castShadow = true; grp.add(r);
      const rf = new THREE.Mesh(reflG, reflMat);
      rf.position.set(side * (hw + 0.42), y + 0.95, z); grp.add(rf);
      (side < 0 ? near : far).add(grp);
    }
  }
  return { near, far };
}

function buildGates() {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0x2A312E, roughness: 0.45, metalness: 0.75 });
  const glowMat = new THREE.MeshBasicMaterial({
    color: PAL.gateGlow, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
  const stripe = new THREE.MeshStandardMaterial({
    color: PAL.gateGlow, emissive: PAL.gateGlow, emissiveIntensity: 2.4, roughness: 0.4 });
  for (const s of route.segs) {
    if (s.type !== 'gate') continue;
    const z = s.z0 + 11, y = s.y0, hw = halfWidthAt(route, z);
    for (const sx of [-hw - 1.3, hw + 1.3]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(1.05, 8.0, 1.05), steel);
      p.position.set(sx, y + 4.0, z); p.castShadow = true; g.add(p);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.3, 0.24), stripe);
      strip.position.set(sx, y + 6.3, z + 0.5); g.add(strip);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 3.8, 1.7, 1.2), steel);
    beam.position.set(0, y + 7.4, z); beam.castShadow = true; g.add(beam);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 3.8, 0.28, 0.3), stripe);
    lip.position.set(0, y + 6.5, z + 0.55); g.add(lip);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 + 2.2, 7.0), glowMat);
    pane.position.set(0, y + 3.5, z); g.add(pane);
  }
  return g;
}

/* -------- set dressing, chunked so only nearby groups draw -------- */
function buildDressing() {
  const rnd = mulberry32(route.seed ^ 0x9E3779B9);
  const nChunks = Math.ceil(route.length / CHUNK);
  const kit = BIOMES.map((b) => ({
    trunk: new THREE.CylinderGeometry(0.16, 0.28, 1.8, 6),
    foliage: new THREE.ConeGeometry(1.6, 5.2, 7),
    trunkMat: new THREE.MeshStandardMaterial({ color: b.trunk, roughness: 0.95 }),
    foliMat: new THREE.MeshStandardMaterial({ color: b.tree, roughness: 0.9, flatShading: true }),
    rockMat: new THREE.MeshStandardMaterial({ color: b.rock, roughness: 0.95, flatShading: true }),
    bushMat: new THREE.MeshStandardMaterial({
      color: new THREE.Color(b.tree).lerp(new THREE.Color(b.ground), 0.45).getHex(),
      roughness: 0.95, flatShading: true }),
  }));
  const rockGeo = new THREE.IcosahedronGeometry(1, 0);
  const bushGeo = new THREE.IcosahedronGeometry(0.8, 0);
  const P = new THREE.Vector3(), Q = new THREE.Quaternion(), Sc = new THREE.Vector3();

  for (let c = 0; c < nChunks; c++) {
    const z0 = c * CHUNK;
    const bio = segAt(route, Math.min(z0 + CHUNK / 2, route.length - 1)).biome;
    const T = kit[bio];
    const grpNear = new THREE.Group(), grpFar = new THREE.Group();
    grpNear.visible = grpFar.visible = false;

    const treeM = [[], []], rockM = [[], []], bushM = [[], []];
    const density = bio === 1 ? 16 : bio === 2 ? 20 : 30;   // canyon is sparser
    for (let i = 0; i < density; i++) {
      const z = z0 + rnd() * CHUNK;
      if (z >= route.length) continue;
      const side = rnd() > 0.5 ? 1 : -1;
      const x = side * (halfWidthAt(route, z) + 13 + Math.pow(rnd(), 0.7) * 74);
      const s = 0.7 + rnd() * 0.8;
      treeM[side < 0 ? 0 : 1].push(new THREE.Matrix4().compose(
        new THREE.Vector3(x, terrainYAt(x, z), z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rnd() * 6.28, (rnd() - 0.5) * 0.09)),
        new THREE.Vector3(s, s * (0.8 + rnd() * 0.5), s)));
    }
    for (let i = 0; i < 12; i++) {
      const z = z0 + rnd() * CHUNK;
      if (z >= route.length) continue;
      const side = rnd() > 0.5 ? 1 : -1;
      const x = side * (halfWidthAt(route, z) + 14 + rnd() * 54);
      const s = 0.5 + rnd() * 1.3;
      rockM[side < 0 ? 0 : 1].push(new THREE.Matrix4().compose(
        new THREE.Vector3(x, terrainYAt(x, z) + s * 0.35, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 3, rnd() * 3, rnd() * 3)),
        new THREE.Vector3(s, s * 0.8, s)));
    }
    for (let i = 0; i < 22; i++) {
      const z = z0 + rnd() * CHUNK;
      if (z >= route.length) continue;
      const side = rnd() > 0.5 ? 1 : -1;
      const x = side * (halfWidthAt(route, z) + 2.5 + rnd() * 16);
      const s = 0.5 + rnd() * 0.9;
      bushM[side < 0 ? 0 : 1].push(new THREE.Matrix4().compose(
        new THREE.Vector3(x, terrainYAt(x, z) + s * 0.3, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rnd() * 6.28, 0)),
        new THREE.Vector3(s * 1.3, s * 0.7, s * 1.3)));
    }

    const mk = (into, geo, mat, mats, cast) => {
      if (!mats.length) return;
      const im = new THREE.InstancedMesh(geo, mat, mats.length);
      for (let i = 0; i < mats.length; i++) im.setMatrixAt(i, mats[i]);
      im.castShadow = !!cast; im.receiveShadow = true;
      im.frustumCulled = false;
      into.add(im);
    };
    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const into = sIdx === 0 ? grpNear : grpFar;
      if (treeM[sIdx].length) {
        // trunk and foliage share instance transforms: two draw calls, one tree
        const trunkM = [], foliM = [];
        for (const m of treeM[sIdx]) {
          m.decompose(P, Q, Sc);
          trunkM.push(new THREE.Matrix4().compose(new THREE.Vector3(P.x, P.y + 0.9 * Sc.y, P.z), Q, Sc));
          foliM.push(new THREE.Matrix4().compose(new THREE.Vector3(P.x, P.y + 3.6 * Sc.y, P.z), Q, Sc));
        }
        mk(into, T.trunk, T.trunkMat, trunkM, false);
        mk(into, T.foliage, T.foliMat, foliM, true);
      }
      mk(into, rockGeo, T.rockMat, rockM[sIdx], true);
      mk(into, bushGeo, T.bushMat, bushM[sIdx], false);
    }

    dressChunks.push({ z0, near: grpNear, far: grpFar });
    worldGroup.add(grpNear); worldGroup.add(grpFar);
  }
}

function updateDressing(z) {
  const i = Math.floor(z / CHUNK);
  const profile = S.view === 'grade';
  for (let k = 0; k < dressChunks.length; k++) {
    const d = dressChunks[k];
    const near = Math.abs(d.z0 / CHUNK - i) <= 2;
    d.far.visible = near;
    d.near.visible = near && !profile;   // would sit between camera and car
  }
}

/* -------- instancing -------- */
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion();
const _v3 = new THREE.Vector3(), _s3 = new THREE.Vector3(1, 1, 1);
const _ax = new THREE.Vector3(0, 1, 0);

function setInstance(mesh, i, x, y, z, s, spin) {
  _q.setFromAxisAngle(_ax, spin || 0);
  const sc = s === undefined ? 1 : s;
  _s3.set(sc, sc, sc); _v3.set(x, y, z);
  _m4.compose(_v3, _q, _s3);
  mesh.setMatrixAt(i, _m4);
}

// a lift drone that clamps on above the car: instantly readable from behind,
// keeps the vehicle visible, and the rotor discs animate for almost nothing.
function buildJetRig() {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0x2E3A40, roughness: 0.45, metalness: 0.7 });
  const glow = new THREE.MeshStandardMaterial({ color: PAL.boost, emissive: PAL.boost,
    emissiveIntensity: 2.6, roughness: 0.4 });
  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.42, 3.4), body);
  spine.position.y = 3.5; g.add(spine);
  for (const p of [[-1.5, 1.2], [1.5, 1.2], [-1.5, -1.2], [1.5, -1.2]]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(p[0]) * 2, 0.2, 0.24), body);
    arm.position.set(0, 3.5, p[1]); g.add(arm);
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.34, 10), glow);
    pod.position.set(p[0], 3.62, p[1]); g.add(pod);
    const rot = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 0.05, 16),
      new THREE.MeshStandardMaterial({ color: 0xBFC8CC, roughness: 0.35, metalness: 0.6,
        transparent: true, opacity: 0.42 }));
    rot.position.set(p[0], 3.86, p[1]); g.add(rot); jetRotors.push(rot);
  }
  for (const sx of [-0.62, 0.62]) {
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 5), body);
    cable.position.set(sx, 2.85, -0.4); g.add(cable);
  }
  g.visible = false;
  return g;
}

function buildJetPickups() {
  const g = new THREE.Group();
  const shell = new THREE.MeshStandardMaterial({ color: 0x2E3A40, roughness: 0.4, metalness: 0.75 });
  const glow = new THREE.MeshStandardMaterial({ color: PAL.boost, emissive: PAL.boost,
    emissiveIntensity: 3.2, roughness: 0.35 });
  for (const j of flatContent.jets) {
    const seg = segAt(route, j.z);
    j.x = laneX(j.lane, seg.lanes);
    const grp = new THREE.Group();
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.85, 1), glow);
    grp.add(core);
    for (const a of [0, Math.PI / 2]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.09, 6, 18), shell);
      ring.rotation.y = a; grp.add(ring);
    }
    grp.position.set(j.x, heightAt(route, j.z) + 2.4, j.z);
    g.add(grp); j.mesh = grp;
  }
  return g;
}

/* The toolbox. Red with a white cross, because a repair pickup has exactly
   one job — to be recognised at 90 km/h by someone who has never seen it. */
function buildFixPickups() {
  const g = new THREE.Group();
  const box = new THREE.MeshStandardMaterial({ color: 0xD8402C, roughness: 0.5, metalness: 0.25 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x2A2E30, roughness: 0.6, metalness: 0.5 });
  const cross = new THREE.MeshStandardMaterial({ color: 0xF6FAF8, emissive: 0xBFE8DE,
    emissiveIntensity: 0.9, roughness: 0.4 });
  for (const f of flatContent.fixes) {
    const seg = segAt(route, f.z);
    f.x = laneX(f.lane, seg.lanes);
    const grp = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.86, 1.0), box);
    body.castShadow = true; grp.add(body);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.16, 1.06), trim);
    lid.position.y = 0.45; grp.add(lid);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.055, 5, 12), trim);
    handle.position.y = 0.62; grp.add(handle);
    for (const r of [0, Math.PI / 2]) {
      const armGeo = new THREE.BoxGeometry(0.86, 0.24, 0.08);
      for (const sz of [-1, 1]) {
        const arm = new THREE.Mesh(armGeo, cross);
        arm.rotation.z = r; arm.position.set(0, 0.02, sz * 0.52);
        grp.add(arm);
      }
    }
    grp.position.set(f.x, heightAt(route, f.z) + 0.62, f.z);
    g.add(grp); f.mesh = grp;
  }
  return g;
}

function buildCoins() {
  const list = flatContent.coins;
  const geo = new THREE.CylinderGeometry(0.52, 0.52, 0.13, 16);
  geo.rotateX(Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({
    color: PAL.coin, roughness: 0.24, metalness: 0.92,
    emissive: new THREE.Color(PAL.coin), emissiveIntensity: 0.6 });
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  for (let i = 0; i < list.length; i++) {
    const c = list[i], s = segAt(route, c.z);
    c.x = laneX(c.lane, s.lanes);
    c.wy = heightAt(route, c.z) + c.y;
    setInstance(mesh, i, c.x, c.wy, c.z, 1);
  }
  mesh.count = Math.max(1, list.length);
  return mesh;
}

function buildStatics() {
  const g = new THREE.Group();
  const blocks = flatContent.obs.filter((o) => o.kind === 'block');
  blockMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2.5, 1.75, 1.9),
    new THREE.MeshStandardMaterial({ color: PAL.block, roughness: 0.62, metalness: 0.08 }),
    Math.max(1, blocks.length));
  blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  blockMesh.frustumCulled = false;
  blockMesh.castShadow = true; blockMesh.receiveShadow = true;
  blocks.forEach((o, i) => {
    const s = segAt(route, o.z);
    o.x = laneX(o.lane, s.lanes); o.inst = i;
    setInstance(blockMesh, i, o.x, heightAt(route, o.z) + 0.88, o.z, 1);
  });
  blockMesh.count = Math.max(1, blocks.length);
  g.add(blockMesh);

  // the warning band: a second instanced pass, one extra draw call for the
  // whole route, that makes a dark block unmistakably a hazard rather than
  // just a dark shape
  if (blocks.length) {
    const bandMat = new THREE.MeshStandardMaterial({
      color: PAL.warn, emissive: PAL.warn, emissiveIntensity: 0.32, roughness: 0.5 });
    blockBand = new THREE.InstancedMesh(
      new THREE.BoxGeometry(2.56, 0.28, 1.96), bandMat, blocks.length);
    blockBand.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    blockBand.frustumCulled = false;
    blocks.forEach((o, i) => setInstance(blockBand, i, o.x, heightAt(route, o.z) + 1.52, o.z, 1));
    g.add(blockBand);
  }

  const barMat = new THREE.MeshStandardMaterial({ color: PAL.bar, roughness: 0.5, metalness: 0.35 });
  const barDark = new THREE.MeshStandardMaterial({ color: 0x2A2A26, roughness: 0.7, metalness: 0.4 });
  const rampMat = new THREE.MeshStandardMaterial({ color: PAL.ramp, roughness: 0.6, metalness: 0.2 });
  for (const o of flatContent.obs) {
    const y = heightAt(route, o.z), s = segAt(route, o.z), hw = s.lanes * CFG.laneW / 2;
    if (o.kind === 'bar') {
      o.x = 0;
      const m = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, 0.55, 2.3), barMat);
      m.position.set(0, y + o.h, o.z); m.castShadow = true; g.add(m); o.mesh = m;
      for (let i = -3; i <= 3; i++) {
        const chev = new THREE.Mesh(new THREE.BoxGeometry(hw * 0.22, 0.58, 0.34), barDark);
        chev.position.set(i * hw * 0.28, y + o.h, o.z + 0.05); g.add(chev);
      }
      for (const sx of [-hw + 0.4, 0, hw - 0.4]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.34, o.h, 0.34), barMat);
        leg.position.set(sx, y + o.h / 2, o.z); leg.castShadow = true; g.add(leg);
      }
    } else if (o.kind === 'ramp') {
      const sh = new THREE.Shape();
      sh.moveTo(0, 0); sh.lineTo(o.len, 0); sh.lineTo(o.len, o.h); sh.closePath();
      const geo = new THREE.ExtrudeGeometry(sh, {
        depth: 2.8, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 1 });
      geo.rotateY(Math.PI / 2); geo.translate(1.4, 0, -o.len / 2);
      o.x = laneX(o.lane, s.lanes);
      const m = new THREE.Mesh(geo, rampMat);
      m.position.set(o.x, y, o.z); m.castShadow = true; g.add(m); o.mesh = m;
    }
  }
  return g;
}

function buildDynamics() {
  const g = new THREE.Group();
  const tBody = new THREE.MeshStandardMaterial({ color: PAL.traffic, roughness: 0.4, metalness: 0.45 });
  const tGlass = new THREE.MeshStandardMaterial({ color: PAL.glass, roughness: 0.15, metalness: 0.2 });
  const tTail = new THREE.MeshStandardMaterial({
    color: PAL.brake, emissive: PAL.brake, emissiveIntensity: 2.2, roughness: 0.5 });
  const dMat = new THREE.MeshStandardMaterial({ color: PAL.block, roughness: 0.6 });
  const tWarn = new THREE.MeshStandardMaterial({
    color: PAL.warn, emissive: PAL.warn, emissiveIntensity: 0.45, roughness: 0.5 });
  const rMat = new THREE.MeshStandardMaterial({ color: PAL.chaser, roughness: 0.95, flatShading: true });
  const shMat = new THREE.MeshBasicMaterial({
    color: PAL.shadow, transparent: true, opacity: 0.3, depthWrite: false });
  const shGeo = new THREE.CircleGeometry(1.5, 14);
  const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.4, 10);
  const wheelMat = new THREE.MeshStandardMaterial({ color: PAL.wheel, roughness: 0.9 });

  for (const o of flatContent.obs) {
    if (o.kind === 'traffic') {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.25, 4.3), tBody);
      body.position.y = 1.05; body.castShadow = true; grp.add(body);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.95, 1.9), tBody);
      cab.position.set(0, 2.0, -0.45); cab.castShadow = true; grp.add(cab);
      // the same amber band every lethal thing wears — one rule, learned once
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.24, 0.12), tWarn);
      stripe.position.set(0, 1.28, -2.2); grp.add(stripe);
      const win = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.5, 0.1), tGlass);
      win.position.set(0, 2.1, 0.5); grp.add(win);
      for (const sx of [-0.72, 0.72]) {
        const t = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.2, 0.08), tTail);
        t.position.set(sx, 1.2, -2.18); grp.add(t);
      }
      for (const p of [[-1.05, 1.5], [1.05, 1.5], [-1.05, -1.5], [1.05, -1.5]]) {
        const w = new THREE.Mesh(wheelGeo, wheelMat);
        w.rotation.z = Math.PI / 2; w.position.set(p[0], 0.5, p[1]); grp.add(w);
      }
      g.add(grp); o.mesh = grp;
    } else if (o.kind === 'drifter') {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.75, 2.1), dMat);
      body.position.y = 0.92; body.castShadow = true; grp.add(body);
      const dStripe = new THREE.Mesh(new THREE.BoxGeometry(2.46, 0.26, 2.16), tWarn);
      dStripe.position.y = 1.56; grp.add(dStripe);
      const sh = new THREE.Mesh(shGeo, shMat);
      sh.rotation.x = -Math.PI / 2; sh.position.y = 0.05; sh.scale.set(1.15, 1.8, 1);
      grp.add(sh);
      g.add(grp); o.mesh = grp;
    } else if (o.kind === 'roller') {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1.55, 0), rMat);
      m.castShadow = true;
      g.add(m); o.mesh = m;
    }
  }
  return g;
}

function buildGradeMeshes() {
  const g = new THREE.Group();
  const kickMat = new THREE.MeshStandardMaterial({ color: PAL.ramp, roughness: 0.6, metalness: 0.2 });
  for (const c of gradeContent.chasms) {
    // a visible kicker: the launch must be something the player can read
    const kz = kickerZ(c), ky = heightAt(route, kz), khw = halfWidthAt(route, kz);
    const sh2 = new THREE.Shape();
    sh2.moveTo(0, 0); sh2.lineTo(5.5, 0); sh2.lineTo(5.5, 1.15); sh2.closePath();
    const kg = new THREE.ExtrudeGeometry(sh2, { depth: khw * 2, bevelEnabled: false });
    kg.rotateY(Math.PI / 2); kg.translate(khw, 0, -2.75);
    const km = new THREE.Mesh(kg, kickMat);
    km.position.set(0, ky, kz); km.castShadow = true; g.add(km);
  }
  for (const c of gradeContent.chasms) {
    const y = heightAt(route, c.z), hw = halfWidthAt(route, c.z);
    const dark = new THREE.MeshStandardMaterial({
      color: new THREE.Color(BIOMES[segAt(route, c.z).biome].earth).multiplyScalar(0.4),
      roughness: 1.0, side: THREE.DoubleSide });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 + 2, c.w + 3), dark);
    floor.rotation.x = -Math.PI / 2; floor.position.set(0, y - 22, c.z); g.add(floor);
    for (const sz of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 + 2, 22), dark);
      wall.position.set(0, y - 12.6, c.z + sz * (c.w / 2)); g.add(wall);
    }
  }
  const rampMat2 = new THREE.MeshStandardMaterial({ color: PAL.ramp, roughness: 0.6, metalness: 0.2 });
  for (const r of gradeContent.ramps) {
    const y = heightAt(route, r.z), hw = halfWidthAt(route, r.z);
    const sh = new THREE.Shape();
    sh.moveTo(0, 0); sh.lineTo(7.0, 0); sh.lineTo(7.0, r.h); sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: hw * 2, bevelEnabled: false });
    geo.rotateY(Math.PI / 2); geo.translate(hw, 0, -3.5);
    const m = new THREE.Mesh(geo, rampMat2);
    m.position.set(0, y, r.z); m.castShadow = true; g.add(m); r.mesh = m;
  }
  // ---- fallers: boulder + ground shadow telegraph ----
  const fallMat = new THREE.MeshStandardMaterial({ color: 0x4A3E34, roughness: 0.95, flatShading: true });
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true,
    opacity: 0.0, depthWrite: false });
  for (const f of gradeContent.fallers) {
    const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(f.r, 0), fallMat);
    rock.castShadow = true; rock.visible = false;
    g.add(rock); f.mesh = rock;
    const sh = new THREE.Mesh(new THREE.CircleGeometry(f.r * 1.5, 18), shadowMat.clone());
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(0, heightAt(route, f.z) + 0.08, f.z);
    sh.visible = false;
    g.add(sh); f.shadow = sh;
  }

  // ---- overhangs: the anti-air hazard. You must be on the ground. ----
  const archMat = new THREE.MeshStandardMaterial({ color: 0x5C5348, roughness: 0.95, flatShading: true });
  const archWarn = new THREE.MeshStandardMaterial({ color: 0xE0B93C, emissive: 0xE0B93C,
    emissiveIntensity: 1.6, roughness: 0.5 });
  for (const a of gradeContent.arches) {
    const y = heightAt(route, a.z), hw = halfWidthAt(route, a.z);
    const grp = new THREE.Group();
    for (const sx of [-hw - 1.1, hw + 1.1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(2.2, a.gap + 2.2, 2.4), archMat);
      leg.position.set(sx, (a.gap + 2.2) / 2, 0); leg.castShadow = true;
      // the leg on the camera's side would stand between you and the car in
      // profile view, so it is hidden there along with the near apron
      if (sx < 0) { nearOccluders.push(leg); }
      grp.add(leg);
    }
    // three offset slabs rather than one box: it reads as fallen rock wedged
    // over the road, not as a shipping container
    for (let i = 0; i < 3; i++) {
      const wdt = hw * 2 + 5 - i * 1.6;
      const slab = new THREE.Mesh(new THREE.BoxGeometry(wdt, 0.85, 2.2 - i * 0.3), archMat);
      slab.position.set((i - 1) * 0.9, a.gap + 0.45 + i * 0.8, (i - 1) * 0.35);
      slab.rotation.z = (i - 1) * 0.035;
      slab.castShadow = true; grp.add(slab);
    }
    // striped underside so the clearance line is unmistakable
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 4.6, 0.22, 2.4), archWarn);
    stripe.position.set(0, a.gap - 0.02, 0); grp.add(stripe);
    grp.position.set(0, y, a.z);
    g.add(grp); a.mesh = grp;
  }

  // ---- speed walls: the wall IS the readout. Green = you have enough. ----
  for (const w of gradeContent.walls) {
    const y = heightAt(route, w.z), hw = halfWidthAt(route, w.z);
    const grp = new THREE.Group();
    const slabMat = new THREE.MeshStandardMaterial({ color: 0x8A8175, roughness: 0.88, flatShading: true });
    const crackMat = new THREE.MeshStandardMaterial({ color: 0x2A2723, roughness: 1.0 });
    // stacked courses with staggered joints, and a dark crack running through:
    // it has to look like something that is ABOUT to give way
    for (let row = 0; row < 3; row++) {
      const cells = 4 + (row % 2);
      for (let i = 0; i < cells; i++) {
        const wdt = hw * 2 / cells;
        const blk = new THREE.Mesh(new THREE.BoxGeometry(wdt * 0.93, 0.74, 1.1), slabMat);
        blk.position.set(-hw + wdt * (i + 0.5), 0.4 + row * 0.8, 0);
        blk.castShadow = true; grp.add(blk);
      }
    }
    for (let i = 0; i < 5; i++) {
      const crack = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.9, 1.18), crackMat);
      crack.position.set((i - 2) * hw * 0.42 + Math.sin(i * 2.1) * 0.5, 0.5 + (i % 3) * 0.8, 0.01);
      crack.rotation.z = Math.sin(i * 1.7) * 0.4; grp.add(crack);
    }
    const gauge = new THREE.MeshStandardMaterial({ color: 0xFF5A3C, emissive: 0xFF5A3C,
      emissiveIntensity: 2.4, roughness: 0.4 });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, 0.3, 1.24), gauge);
    bar.position.set(0, 2.62, 0); grp.add(bar);
    grp.position.set(0, y, w.z);
    g.add(grp); w.mesh = grp; w.gauge = gauge;
  }

  const rockMats = BIOMES.map((b) => new THREE.MeshStandardMaterial({
    color: b.rock, roughness: 0.95, flatShading: true }));
  for (const r of gradeContent.rocks) {
    const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r.r, 0), rockMats[segAt(route, r.z).biome]);
    m.position.set(r.off, heightAt(route, r.z) + r.r * 0.6, r.z);
    m.rotation.set(r.z, r.off, r.r);
    m.castShadow = true; m.receiveShadow = true;
    g.add(m); r.mesh = m;
  }
  const bMat = new THREE.MeshStandardMaterial({
    color: PAL.boost, emissive: PAL.boost, emissiveIntensity: 2.8,
    roughness: 0.4, transparent: true, opacity: 0.92,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  for (const b of gradeContent.boosts) {
    const grp = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 1.15), bMat);
      m.rotation.x = -Math.PI / 2; m.position.z = i * 2.1; grp.add(m);
    }
    grp.position.set(0, heightAt(route, b.z) + 0.06, b.z);
    g.add(grp); b.mesh = grp;
  }
  const mMat = new THREE.MeshStandardMaterial({
    color: 0xFFFFFF, emissive: 0xFFFFFF, emissiveIntensity: 0.55, roughness: 0.7,
    transparent: true, opacity: 0.7,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  for (const mk of gradeContent.markers) {
    const grp = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(6.2, 0.52), mMat);
      m.rotation.x = -Math.PI / 2; m.position.z = i * 3.2; grp.add(m);
    }
    grp.position.set(0, heightAt(route, mk.z) + 0.07, mk.z);
    g.add(grp); mk.mesh = grp;
  }
  const cMat = new THREE.MeshStandardMaterial({ color: PAL.chaser, roughness: 0.95, flatShading: true });
  for (const c of gradeContent.chasers) {
    const m = new THREE.Mesh(new THREE.IcosahedronGeometry(5.0, 1), cMat);
    m.visible = false; m.castShadow = true;
    g.add(m); c.mesh = m;
  }
  return g;
}

/* -------- the vehicle -------- */
function buildCar() {
  const g = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: PAL.car, roughness: 0.34, metalness: 0.55 });
  carPaintMat = paint;
  const deep = new THREE.MeshStandardMaterial({ color: PAL.carDeep, roughness: 0.42, metalness: 0.5 });
  const dark = new THREE.MeshStandardMaterial({ color: PAL.carDark, roughness: 0.62, metalness: 0.45 });
  const glass = new THREE.MeshStandardMaterial({
    color: PAL.glass, roughness: 0.08, metalness: 0.25, transparent: true, opacity: 0.82 });
  const tyre = new THREE.MeshStandardMaterial({ color: PAL.wheel, roughness: 0.92, metalness: 0.0 });
  const rim = new THREE.MeshStandardMaterial({ color: PAL.rim, roughness: 0.28, metalness: 0.9 });
  const lampMat = new THREE.MeshStandardMaterial({
    color: PAL.lamp, emissive: PAL.lamp, emissiveIntensity: 2.8, roughness: 0.3 });
  const brakeMat = new THREE.MeshStandardMaterial({
    color: PAL.brake, emissive: PAL.brake, emissiveIntensity: 0.5, roughness: 0.4 });

  const body = new THREE.Group();

  // main tub: an extruded, bevelled side profile — reads far better than a box
  const prof = new THREE.Shape();
  prof.moveTo(-2.05, 0.10);
  prof.lineTo(-1.55, -0.22);
  prof.lineTo(1.62, -0.22);
  prof.lineTo(2.10, 0.14);
  prof.lineTo(2.02, 0.70);
  prof.lineTo(0.52, 0.86);
  prof.lineTo(-0.30, 1.42);
  prof.lineTo(-1.42, 1.40);
  prof.lineTo(-2.02, 0.80);
  prof.closePath();
  const tubGeo = new THREE.ExtrudeGeometry(prof, {
    depth: 1.92, bevelEnabled: true, bevelSize: 0.11, bevelThickness: 0.1, bevelSegments: 2 });
  // rotateY(+90°) maps the shape's extrusion axis z -> world +x, so the tub
  // spans x = 0 .. depth. It must be pulled back by HALF the depth to sit on
  // the car's centreline. Translating the other way parked the whole painted
  // shell one body-width to the side of the chassis — the "red car hanging on
  // to the car" that has been visible in the chase view since the model was
  // written. Everything else (skid, bars, lights, wheels) was already centred,
  // which is why it read as a second vehicle rather than a broken one.
  tubGeo.rotateY(Math.PI / 2);
  tubGeo.translate(-1.92 / 2, 1.02, 0);
  const tub = new THREE.Mesh(tubGeo, paint);
  tub.castShadow = true; body.add(tub);

  const skid = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.2, 3.5), dark);
  skid.position.y = 0.72; body.add(skid);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.08, 1.5), deep);
  roof.position.set(0, 2.42, -0.62); body.add(roof);
  const wind = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.78, 0.1), glass);
  wind.position.set(0, 2.06, 0.16); wind.rotation.x = -0.34; body.add(wind);

  const tube = new THREE.CylinderGeometry(0.075, 0.075, 1, 6);
  const bar = (x1, y1, z1, x2, y2, z2) => {
    const a = new THREE.Vector3(x1, y1, z1), b = new THREE.Vector3(x2, y2, z2);
    const m = new THREE.Mesh(tube, dark);
    m.position.copy(a).lerp(b, 0.5);
    m.scale.y = a.distanceTo(b);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    m.castShadow = true;
    body.add(m);
  };
  bar(-0.80, 1.44, -0.10, -0.80, 2.42, -0.62);
  bar(0.80, 1.44, -0.10, 0.80, 2.42, -0.62);
  bar(-0.80, 1.40, -1.62, -0.80, 2.42, -0.98);
  bar(0.80, 1.40, -1.62, 0.80, 2.42, -0.98);
  bar(-0.80, 2.42, -0.62, 0.80, 2.42, -0.62);
  bar(-0.80, 2.42, -0.98, 0.80, 2.42, -0.98);
  bar(-0.80, 2.42, -0.62, -0.80, 2.42, -0.98);
  bar(0.80, 2.42, -0.62, 0.80, 2.42, -0.98);

  const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.32, 0.26, 0.34), dark);
  bumper.position.set(0, 1.02, 2.12); bumper.castShadow = true; body.add(bumper);
  for (const sx of [-0.86, 0.86]) {
    const l = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.12, 12), lampMat);
    l.rotation.x = Math.PI / 2; l.position.set(sx, 1.42, 2.08); body.add(l);
    const beam = new THREE.Mesh(new THREE.ConeGeometry(1.5, 12, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: PAL.lamp, transparent: true, opacity: 0.06,
        side: THREE.DoubleSide, depthWrite: false }));
    beam.rotation.x = -Math.PI / 2; beam.position.set(sx, 1.42, 8.0);
    beam.visible = false; body.add(beam); headBeams.push(beam);
  }
  const tailgate = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.66, 0.12), deep);
  tailgate.position.set(0, 1.06, -2.06); body.add(tailgate);
  for (const sx of [-0.68, 0.68]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.2, 0.12), brakeMat);
    b.position.set(sx, 1.34, -2.1); body.add(b); brakeLights.push(b);
  }
  // roof light bar — reads instantly from the chase camera
  const lightBar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.16, 0.2), dark);
  lightBar.position.set(0, 2.56, -0.8); body.add(lightBar);
  for (const sx of [-0.5, -0.17, 0.17, 0.5]) {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.2, 0.14), lampMat);
    pod.position.set(sx, 2.56, -0.7); body.add(pod);
  }
  for (const sx of [-0.46, 0.46]) {
    const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.5, 8), rim);
    ex.rotation.x = Math.PI / 2; ex.position.set(sx, 0.86, -2.1); body.add(ex);
  }

  g.add(body);
  g.userData.body = body;

  const tyreGeo = new THREE.CylinderGeometry(0.8, 0.8, 0.68, 16);
  const treadGeo = new THREE.TorusGeometry(0.79, 0.1, 5, 14);
  const hubGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.72, 8);
  for (const p of [[-1.18, 1.38], [1.18, 1.38], [-1.18, -1.42], [1.18, -1.42]]) {
    const hub = new THREE.Group();
    const t = new THREE.Mesh(tyreGeo, tyre); t.rotation.z = Math.PI / 2; t.castShadow = true; hub.add(t);
    const tr = new THREE.Mesh(treadGeo, tyre); tr.rotation.y = Math.PI / 2; hub.add(tr);
    const r = new THREE.Mesh(hubGeo, rim); r.rotation.z = Math.PI / 2; hub.add(r);
    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.13, 0.1), rim);
      spoke.rotation.x = (i / 5) * Math.PI;
      hub.add(spoke);
    }
    hub.position.set(p[0], 0.8, p[1]);
    g.add(hub); wheelHubs.push(hub);
  }

  carShadow = new THREE.Mesh(new THREE.CircleGeometry(2.1, 20),
    new THREE.MeshBasicMaterial({ color: PAL.shadow, transparent: true, opacity: 0.34, depthWrite: false }));
  carShadow.rotation.x = -Math.PI / 2;
  return g;
}

/* The ghost is a slab of light, not a second car. A ghost vehicle invites
   you to look at it; a marker invites you to look at where it IS, which is
   the only information it carries. It also costs one draw call. */
function buildGhostCar() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    color: 0x2FD3E2, transparent: true, opacity: 0.30,
    depthWrite: false, side: THREE.DoubleSide, fog: false });
  const bar = new THREE.Mesh(new THREE.BoxGeometry(CFG.laneW * 3.4, 0.08, 0.55), mat);
  bar.position.y = 0.08; g.add(bar);
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.6, 0.4), mat);
    post.position.set(sx * CFG.laneW * 1.7, 1.3, 0); g.add(post);
  }
  const cap = new THREE.Mesh(new THREE.BoxGeometry(CFG.laneW * 3.4, 0.12, 0.4), mat);
  cap.position.y = 2.6; g.add(cap);
  g.visible = false;
  g.renderOrder = 3;
  return g;
}

/* A pop-out glider rather than a separate flying vehicle. The player has
   spent the whole run learning to read this car's silhouette; swapping it for
   something else at the one moment the rules change would throw that away. */
function buildGlider() {
  const g = new THREE.Group();
  /* The flight camera looks DOWN at the car, so a wing's plan area is what
     the player actually sees — not its edge. The first version used 5.6 x 1.9
     panels at near-full opacity, which from above read as one solid teal slab
     covering the vehicle rather than as wings. Narrow chord, real sweep,
     dihedral, and enough transparency to see the car through them. */
  const skin = new THREE.MeshStandardMaterial({
    color: 0x2FD3E2, emissive: 0x1A8C98, emissiveIntensity: 0.7,
    roughness: 0.32, metalness: 0.25, transparent: true, opacity: 0.52,
    side: THREE.DoubleSide, depthWrite: false });
  const edge = new THREE.MeshStandardMaterial({
    color: 0xBFF4FA, emissive: 0x2FD3E2, emissiveIntensity: 1.5, roughness: 0.3 });
  const strut = new THREE.MeshStandardMaterial({ color: 0x2A2E30, roughness: 0.6, metalness: 0.6 });
  for (const sx of [-1, 1]) {
    /* Short chord and a real gap over the fuselage. The previous pass used a
       4.4 x 0.95 panel at x = +/-3.1, so the two wings met in the middle and
       read as one table laid across the roof. Wings are recognisable by the
       SPACE between them as much as by their shape. */
    const wing = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.09, 0.62), skin);
    wing.position.set(sx * 3.5, 3.45, -0.55);
    wing.rotation.z = sx * -0.16;          // dihedral
    wing.rotation.y = sx * 0.26;           // sweep
    g.add(wing);
    // a bright leading edge does the reading; the panel is only suggestion
    const le = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.08, 0.1), edge);
    le.position.set(sx * 3.5, 3.5, -0.28);
    le.rotation.z = sx * -0.16; le.rotation.y = sx * 0.26;
    g.add(le);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 0.45), edge);
    tip.position.set(sx * 5.1, 3.72, -0.95); g.add(tip);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.2, 6), strut);
    bar.position.set(sx * 1.85, 2.9, -0.5);
    bar.rotation.z = sx * -0.3; g.add(bar);
  }
  const tail = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.09, 0.45), skin);
  tail.position.set(0, 3.5, -2.6); g.add(tail);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.8, 0.5), edge);
  fin.position.set(0, 3.9, -2.6); g.add(fin);
  g.visible = false;
  return g;
}

let flyGroup = null;
function buildFlyMeshes(fr) {
  clearFlyMeshes();
  flyGroup = new THREE.Group();
  const ringMat = new THREE.MeshStandardMaterial({
    color: PAL.coin, emissive: PAL.coin, emissiveIntensity: 1.5,
    roughness: 0.4, transparent: true, opacity: 0.92 });
  const hazMat = new THREE.MeshStandardMaterial({
    color: PAL.hazard, roughness: 0.6, metalness: 0.4, flatShading: true });
  const warnMat = new THREE.MeshStandardMaterial({
    color: PAL.warn, emissive: PAL.warn, emissiveIntensity: 1.2, roughness: 0.5 });
  for (const g of fr.rings) {
    const m = new THREE.Mesh(new THREE.TorusGeometry(g.r, 0.28, 8, 22), ringMat);
    m.position.set(g.x, g.y, g.z);
    flyGroup.add(m); g.mesh = m;
  }
  for (const h of fr.hazards) {
    const grp = new THREE.Group();
    const body = new THREE.Mesh(new THREE.IcosahedronGeometry(h.r, 1), hazMat);
    grp.add(body);
    // the same amber band every lethal-looking thing wears, so it reads as
    // "avoid" without a word of explanation
    const band = new THREE.Mesh(new THREE.TorusGeometry(h.r * 1.12, 0.16, 6, 16), warnMat);
    band.rotation.x = Math.PI / 2; grp.add(band);
    for (const sx of [-1, 1]) {
      const rotor = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.08, 0.24), warnMat);
      rotor.position.set(sx * h.r * 0.9, h.r * 0.7, 0);
      grp.add(rotor);
    }
    grp.position.set(h.x, h.y, h.z);
    flyGroup.add(grp); h.mesh = grp;
  }
  scene.add(flyGroup);
}
function clearFlyMeshes() {
  if (!flyGroup) return;
  scene.remove(flyGroup);
  disposeGroup(flyGroup);
  flyGroup = null;
}

/* A canopy, two pumps and a sign, parked once and moved to wherever the stop
   happens. Building it into the route would mean the generator knowing about
   rest stops; moving one prop is cheaper and looks identical. */
function buildRestRig() {
  // built centred on its own origin. The first version baked a +13 offset into
  // every part, which made "where is the station" a question you had to do
  // arithmetic to answer — and it was off the right edge of a portrait screen.
  const g = new THREE.Group();
  const post = new THREE.MeshStandardMaterial({ color: 0x33383B, roughness: 0.6, metalness: 0.5 });
  const roof = new THREE.MeshStandardMaterial({ color: 0xE8EDEA, roughness: 0.5 });
  const trim = new THREE.MeshStandardMaterial({
    color: 0x4BE08A, emissive: 0x4BE08A, emissiveIntensity: 1.3, roughness: 0.4 });
  const sign = new THREE.MeshStandardMaterial({
    color: 0xF5C445, emissive: 0xF5C445, emissiveIntensity: 1.1, roughness: 0.4 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(20, 0.24, 24),
    new THREE.MeshStandardMaterial({ color: 0x2C3033, roughness: 0.95 }));
  base.position.set(0, 0.12, 0); g.add(base);
  const canopy = new THREE.Mesh(new THREE.BoxGeometry(17, 0.7, 15), roof);
  canopy.position.set(0, 6.4, 0); canopy.castShadow = true; g.add(canopy);
  const band = new THREE.Mesh(new THREE.BoxGeometry(17.2, 0.28, 15.2), trim);
  band.position.set(0, 5.9, 0); g.add(band);
  for (const px of [-6.5, 6.5]) for (const pz of [-6, 6]) {
    const p2 = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 6.3, 8), post);
    p2.position.set(px, 3.2, pz); p2.castShadow = true; g.add(p2);
  }
  for (const pz of [-3.5, 3.5]) {
    const pump = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.4, 1.1), roof);
    pump.position.set(0, 1.4, pz); pump.castShadow = true; g.add(pump);
    const face = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 0.1), trim);
    face.position.set(-0.8, 1.9, pz); face.rotation.y = Math.PI / 2; g.add(face);
  }
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 13, 8), post);
  mast.position.set(-9.6, 6.5, -10); g.add(mast);
  const board = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.0, 6.4), sign);
  board.position.set(-9.6, 11.5, -10); g.add(board);
  g.visible = false;
  return g;
}

/* ============================================================ THE STORE
   An actual interior you walk into, with the goods on shelves.

   Two decisions make this cheap. First, the room is built ONCE and parked far
   below the world — the camera goes to it rather than it coming to the route,
   so it can never intersect terrain and needs no per-stop generation. Second,
   every material is unlit and fog-free: a shop interior should look the same
   at noon on the green route and at dusk on the ridge, and making it immune to
   the world's lighting is both truer and one less thing to go wrong.

   The room is a closed box for the same reason — no sky leaks in at the seams
   from whatever biome happens to be outside. */
const STORE_ORIGIN = { x: 0, y: -6000, z: 0 };

function storeMat(hex, opts) {
  return new THREE.MeshBasicMaterial(Object.assign({ color: hex, fog: false }, opts || {}));
}

function buildStore() {
  /* A NARROW, DEEP room, because the screen is narrow and deep.

     The first version was 15 m wide and 13 m deep, which is the shape of a
     real shop and completely wrong for a phone: at 62 degrees vertical fov and
     a 0.46 aspect the horizontal view is about +/-15 degrees, so from the door
     you saw a two-metre slice of the back wall and nothing else. Built to the
     frame instead — a corridor with the goods stacked up its walls — the same
     camera sees the whole room, and the aisle gives it depth. */
  const g = new THREE.Group();
  const W = 9.2, D = 19, H = 5.4;
  const box = (w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); g.add(m); return m;
  };

  const floor = storeMat(0x2A3136), floorLight = storeMat(0x39424A);
  const wall = storeMat(0x1E262B), wallHi = storeMat(0x27333A);
  const ceil = storeMat(0x141A1F), strip = storeMat(0xEAF8F4);
  const shelfMat = storeMat(0x3B464E), edgeMat = storeMat(0x55636D);
  const counterMat = storeMat(0x8A5A32);
  const glass = storeMat(0x9FE0EE, { transparent: true, opacity: 0.2, side: THREE.DoubleSide });

  for (let i = -3; i <= 3; i++) for (let j = -7; j <= 7; j++) {
    box(W / 7, 0.1, D / 15, (i + j) % 2 ? floor : floorLight, i * W / 7, 0, j * D / 15)
      .renderOrder = -2;
  }
  box(W, H, 0.2, wall, 0, H / 2, -D / 2);
  box(0.2, H, D, wallHi, -W / 2, H / 2, 0);
  box(0.2, H, D, wallHi, W / 2, H / 2, 0);
  box(W, 0.2, D, ceil, 0, H, 0);
  box(W, H, 0.2, wall, 0, H / 2, D / 2);
  // ceiling strips down the aisle: they give the corridor its perspective
  for (let i = -3; i <= 2; i++) box(2.6, 0.12, 0.42, strip, 0, H - 0.2, i * 3.0);

  // the window on the back wall, with the forecourt beyond
  box(5.6, 2.3, 0.12, glass, 0, 2.9, -D / 2 + 0.16);
  box(5.4, 2.15, 0.06, storeMat(0x2E5C74), 0, 2.9, -D / 2 + 0.23).renderOrder = -1;
  for (const px of [-1.7, 1.7]) box(0.8, 1.3, 0.06, storeMat(0x14202A), px, 2.3, -D / 2 + 0.27);
  box(5.8, 0.22, 0.3, storeMat(0xF5C445), 0, 4.25, -D / 2 + 0.2);   // sign over the window

  // --- LEFT WALL: the dry-goods run. Shelves face the aisle.
  for (const y of [0.85, 1.7, 2.55, 3.4]) {
    box(0.1, 0.1, 11, shelfMat, -W / 2 + 1.5, y, -3);
    box(1.5, 0.12, 11, shelfMat, -W / 2 + 0.75, y, -3);
    box(1.55, 0.09, 11, edgeMat, -W / 2 + 0.75, y + 0.07, -3);
  }
  const junk = [0x4A5560, 0x5A4A3C, 0x3E5A4C, 0x6A5A44, 0x44506A, 0x6A4450];
  for (let i = 0; i < 34; i++) {
    const y = [0.85, 1.7, 2.55, 3.4][i % 4] + 0.28;
    box(0.36, 0.44, 0.3, storeMat(junk[i % junk.length]),
      -W / 2 + 0.6 + (i % 2) * 0.5, y, -8 + ((i * 1.37) % 10.4));
  }

  // --- RIGHT WALL: the fridge run, lit from inside
  box(1.6, 4.4, 10, shelfMat, W / 2 - 0.8, 2.2, -2.5);
  box(0.12, 3.6, 9.4, glass, W / 2 - 1.55, 2.2, -2.5);
  box(0.08, 3.4, 9.2, storeMat(0xA8ECF6), W / 2 - 1.48, 2.2, -2.5).renderOrder = -1;
  for (const y of [1.1, 2.1, 3.1]) box(1.1, 0.08, 9.2, shelfMat, W / 2 - 1.0, y, -2.5);
  for (let i = 0; i < 27; i++) {
    box(0.24, 0.42, 0.24, storeMat([0xE0483A, 0x3FC8E0, 0xF0B93A][i % 3]),
      W / 2 - 1.1, [1.1, 2.1, 3.1][i % 3] + 0.25, -6.9 + Math.floor(i / 3) * 1.05);
  }

  // --- the counter, at the far end where a counter belongs
  box(4.2, 1.15, 1.4, counterMat, 1.4, 0.58, -8.4);
  box(4.3, 0.12, 1.5, storeMat(0xB9834E), 1.4, 1.2, -8.4);
  box(0.66, 0.5, 0.46, storeMat(0x2A3238), 2.8, 1.5, -8.4);
  box(0.85, 1.2, 0.55, storeMat(0x3E6A78), 0.2, 1.55, -9.1);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), storeMat(0xC59A6E));
  head.position.set(0.2, 2.45, -9.1); g.add(head);
  box(0.74, 0.2, 0.62, storeMat(0xE05A3A), 0.2, 2.7, -9.1);

  // end-cap plinths under each purchasable, so the goods are merchandised
  // rather than hovering. The counter has its own surface, so it gets none.
  const plinth = storeMat(0x46525A), plinthTop = storeMat(0x5E6C76);
  for (const id of ['fuel', 'cheap', 'repair', 'drink']) {
    const sp = STORE_SPOTS[id];
    const h = sp.y - 0.42;
    box(1.15, h, 1.0, plinth, sp.x, h / 2, sp.z);
    box(1.25, 0.09, 1.1, plinthTop, sp.x, h + 0.04, sp.z);
    box(1.26, 0.05, 1.11, storeMat(0x4BE08A), sp.x, h - 0.1, sp.z);
  }

  // --- coffee, by the door, because that is where it always is
  box(1.2, 1.8, 0.9, storeMat(0x33403A), -2.9, 1.8, 6.2);
  box(0.9, 0.42, 0.08, storeMat(0x6BFFB2), -2.9, 2.35, 5.72);

  g.position.set(STORE_ORIGIN.x, STORE_ORIGIN.y, STORE_ORIGIN.z);
  g.visible = false;
  return g;
}

/* The five things you can actually buy, as objects on the shelves. Each is
   built at a known spot so a DOM price tag can be projected onto it — text
   rendered in the canvas would be blurry, expensive, and a nightmare to
   localise, whereas an HTML chip pinned to a projected point is crisp and
   free. */
/* Down the AISLE, not on the side walls.

   A phone's horizontal cone is about +/-15 degrees, so at six metres you can
   see a strip about three metres wide — anything on a side wall is outside it.
   Putting the five purchasables on end-cap plinths down the middle of the shop
   is both the fix and what a real shop does with the stock it wants you to
   pick up. They alternate left and right for rhythm and step back in depth, so
   the frame reads as a corridor with things in it. */
const STORE_SPOTS = {
  // `tagY` is how far above the object its label floats, tuned per item so the
  // five labels fan out instead of stacking. Perspective alone does not
  // separate them: things further down the aisle project higher AND smaller,
  // which bunches their labels into one unreadable pile.
  fuel:   { x: -1.00, y: 1.30, z: -2.4, tagY: 0.5,  side: -1 },
  cheap:  { x:  1.05, y: 1.40, z: -4.0, tagY: 1.7,  side:  1 },
  repair: { x: -1.15, y: 1.50, z: -5.5, tagY: 0.7,  side: -1 },
  drink:  { x:  1.25, y: 1.58, z: -6.9, tagY: 2.3,  side:  1 },
  code:   { x:  1.30, y: 1.50, z: -8.4, tagY: 0.8,  side:  1 },
};

function buildStoreGoods(parent) {
  const out = {};
  const put = (id, mesh) => {
    const sp = STORE_SPOTS[id];
    mesh.position.set(sp.x, sp.y, sp.z);
    parent.add(mesh);
    out[id] = mesh;
  };
  const bx = (w, h, d, mat) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);

  // a red jerry can on the floor by the door
  const fuel = new THREE.Group();
  const canBody = bx(0.62, 0.78, 0.34, storeMat(0xD8402C)); fuel.add(canBody);
  const spout = bx(0.13, 0.3, 0.13, storeMat(0x2A2E30)); spout.position.set(0.18, 0.5, 0); fuel.add(spout);
  const handle = bx(0.46, 0.1, 0.1, storeMat(0x2A2E30)); handle.position.set(-0.05, 0.45, 0); fuel.add(handle);
  const stripe = bx(0.64, 0.12, 0.36, storeMat(0xF2A035)); stripe.position.y = 0.05; fuel.add(stripe);
  put('fuel', fuel);

  // the toolbox, matching the repair kits on the road
  const kit = new THREE.Group();
  kit.add(bx(0.78, 0.44, 0.5, storeMat(0xD8402C)));
  const lid = bx(0.82, 0.09, 0.54, storeMat(0x2A2E30)); lid.position.y = 0.25; kit.add(lid);
  const grip = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.03, 5, 10), storeMat(0x2A2E30));
  grip.position.y = 0.35; kit.add(grip);
  for (const r of [0, Math.PI / 2]) {
    const arm = bx(0.42, 0.1, 0.06, storeMat(0xF6FAF8));
    arm.rotation.z = r; arm.position.z = 0.27; kit.add(arm);
  }
  put('repair', kit);

  // the good drink, in the fridge, glowing because it is the fridge
  const good = new THREE.Group();
  const gc = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.52, 12), storeMat(0x3FC8E0));
  good.add(gc);
  const gband = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.155, 0.14, 12), storeMat(0xF6FAF8));
  good.add(gband);
  put('drink', good);

  // and the one from the bottom shelf, dented, in a colour nobody chose
  const bad = new THREE.Group();
  const bc = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.5, 12), storeMat(0x8A9A3A));
  bc.rotation.z = 0.16; bad.add(bc);
  const bband = new THREE.Mesh(new THREE.CylinderGeometry(0.156, 0.156, 0.12, 12), storeMat(0x5A6A28));
  bband.rotation.z = 0.16; bad.add(bband);
  const dent = bx(0.1, 0.16, 0.1, storeMat(0x6A7A2A)); dent.position.set(0.12, 0.06, 0.08); bad.add(dent);
  put('cheap', bad);

  // a plain envelope on the counter. The attendant is not explaining it.
  const env = new THREE.Group();
  const paper = bx(0.5, 0.04, 0.34, storeMat(0xF0EAD8)); paper.rotation.y = 0.3; env.add(paper);
  const flap = bx(0.3, 0.05, 0.2, storeMat(0xD8CDB2)); flap.rotation.y = 0.3; flap.position.y = 0.03; env.add(flap);
  const q = bx(0.06, 0.05, 0.18, storeMat(0xF5C445)); q.rotation.y = 0.3; q.position.set(0, 0.06, 0); env.add(q);
  put('code', env);

  return out;
}

/* The passcode payoff: a ship, a beam, and a lane that briefly stops being a
   problem. It is a one-shot spectacle, so it is built once and parked. */
function buildBeamRig() {
  const g = new THREE.Group();
  const hull = new THREE.MeshStandardMaterial({ color: 0x27313A, roughness: 0.35, metalness: 0.8 });
  const glow = new THREE.MeshStandardMaterial({
    color: 0x6BFFB2, emissive: 0x6BFFB2, emissiveIntensity: 2.2, roughness: 0.3 });
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x6BFFB2, transparent: true, opacity: 0.18,
    side: THREE.DoubleSide, depthWrite: false });
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(7.5, 4.2, 2.0, 18), hull);
  disc.position.y = 34; g.add(disc);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(3.1, 14, 10), glow);
  dome.position.y = 35.6; g.add(dome);
  for (let i = 0; i < 8; i++) {
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.44, 8, 6), glow);
    lamp.position.set(Math.cos(i / 8 * 6.28) * 6.2, 33.2, Math.sin(i / 8 * 6.28) * 6.2);
    g.add(lamp);
  }
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 1.9, 33, 16, 1, true), beamMat);
  beam.position.y = 16.5; g.add(beam);
  g.visible = false;
  return g;
}
let restRig = null, beamRig = null, storeRig = null, storeGoods = null;

/* -------- particles -------- */
function makeParticles(count, size, color, opacity, sprite) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) pos[i * 3 + 1] = -9999;
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color, size, sizeAttenuation: true, transparent: true,
    opacity: opacity === undefined ? 0.7 : opacity, depthWrite: false, map: sprite || null });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return {
    pts, pos, count, head: 0,
    grav: 14,                     // smoke overrides this: it rises, it does not fall
    drag: 0,
    life: new Float32Array(count), vel: new Float32Array(count * 3),
    emit(x, y, z, vx, vy, vz, life) {
      const i = this.head; this.head = (this.head + 1) % this.count;
      this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
      this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
      this.life[i] = life;
    },
    update(dt) {
      let any = false;
      for (let i = 0; i < this.count; i++) {
        if (this.life[i] <= 0) continue;
        this.life[i] -= dt;
        if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -9999; any = true; continue; }
        this.pos[i * 3] += this.vel[i * 3] * dt;
        this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
        this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
        this.vel[i * 3 + 1] -= this.grav * dt;
        if (this.drag) {
          const k = 1 - Math.min(1, this.drag * dt);
          this.vel[i * 3] *= k; this.vel[i * 3 + 1] *= k; this.vel[i * 3 + 2] *= k;
        }
        any = true;
      }
      if (any) this.pts.geometry.attributes.position.needsUpdate = true;
    },
  };
}

/* ==================================================================
   POST — hand-written: bright pass, separable blur at quarter res,
   then ACES + vignette + grain + speed-scaled aberration.
   ================================================================== */
const FS_VERT = `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const BRIGHT_FRAG = `
precision mediump float;
uniform sampler2D tDiffuse; uniform float uThresh, uKnee;
varying vec2 vUv;
void main(){
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float s = clamp((l - uThresh) / max(uKnee, 0.0001), 0.0, 1.0);
  gl_FragColor = vec4(c * s, 1.0);
}`;

const BLUR_FRAG = `
precision mediump float;
uniform sampler2D tDiffuse; uniform vec2 uDir;
varying vec2 vUv;
void main(){
  vec3 sum = texture2D(tDiffuse, vUv).rgb * 0.227;
  sum += texture2D(tDiffuse, vUv + uDir * 1.385).rgb * 0.316;
  sum += texture2D(tDiffuse, vUv - uDir * 1.385).rgb * 0.316;
  sum += texture2D(tDiffuse, vUv + uDir * 3.253).rgb * 0.070;
  sum += texture2D(tDiffuse, vUv - uDir * 3.253).rgb * 0.070;
  gl_FragColor = vec4(sum, 1.0);
}`;

const COMP_FRAG = `
precision highp float;
uniform sampler2D tDiffuse, tBloom;
uniform float uBloom, uExposure, uVignette, uGrain, uAberr, uTime, uFlash;
uniform vec3 uFlashCol;
varying vec2 vUv;

vec3 aces(vec3 x){
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
float rand(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main(){
  vec2 uv = vUv;
  vec2 off = (uv - 0.5) * uAberr;
  vec3 col;
  col.r = texture2D(tDiffuse, uv + off).r;
  col.g = texture2D(tDiffuse, uv).g;
  col.b = texture2D(tDiffuse, uv - off).b;

  col += texture2D(tBloom, uv).rgb * uBloom;
  col *= uExposure;
  col = aces(col);

  float d = distance(uv, vec2(0.5));
  col *= 1.0 - smoothstep(0.42, 0.95, d) * uVignette;

  col += (rand(uv * 900.0 + uTime) - 0.5) * uGrain;
  col = mix(col, uFlashCol, uFlash);

  gl_FragColor = vec4(pow(max(col, 0.0), vec3(0.4545)), 1.0);
}`;

const post = { enabled: true, bloom: true };

function makeQuad(mat) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  return new THREE.Mesh(g, mat);
}

function initPost() {
  const type = renderer.capabilities.isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const opts = { type, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: true, stencilBuffer: false };
  post.rtScene = new THREE.WebGLRenderTarget(2, 2, opts);
  post.rtA = new THREE.WebGLRenderTarget(2, 2, Object.assign({}, opts, { depthBuffer: false }));
  post.rtB = new THREE.WebGLRenderTarget(2, 2, Object.assign({}, opts, { depthBuffer: false }));

  post.matBright = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, uThresh: { value: 0.70 }, uKnee: { value: 0.42 } },
    vertexShader: FS_VERT, fragmentShader: BRIGHT_FRAG, depthTest: false, depthWrite: false });
  post.matBlur = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, uDir: { value: new THREE.Vector2() } },
    vertexShader: FS_VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false });
  post.matComp = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null }, tBloom: { value: null },
      uBloom: { value: 0.62 }, uExposure: { value: 1.0 }, uVignette: { value: 0.40 },
      uGrain: { value: 0.006 }, uAberr: { value: 0.0 }, uTime: { value: 0 },
      uFlash: { value: 0 }, uFlashCol: { value: new THREE.Color(1, 1, 1) },
    },
    vertexShader: FS_VERT, fragmentShader: COMP_FRAG, depthTest: false, depthWrite: false });

  post.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  post.quad = makeQuad(post.matComp);
  post.scene = new THREE.Scene();
  post.scene.add(post.quad);
  post.black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  post.black.needsUpdate = true;
}

function resizePost(w, h, dpr) {
  const W = Math.max(2, Math.floor(w * dpr)), H = Math.max(2, Math.floor(h * dpr));
  post.rtScene.setSize(W, H);
  post.rtA.setSize(Math.max(2, W >> 2), Math.max(2, H >> 2));
  post.rtB.setSize(Math.max(2, W >> 2), Math.max(2, H >> 2));
}

function renderPost(flashAmt, flashCol) {
  if (!post.enabled) { renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
  renderer.setRenderTarget(post.rtScene);
  renderer.clear();
  renderer.render(scene, camera);

  if (post.bloom) {
    post.quad.material = post.matBright;
    post.matBright.uniforms.tDiffuse.value = post.rtScene.texture;
    renderer.setRenderTarget(post.rtA);
    renderer.render(post.scene, post.cam);

    const w = post.rtA.width, h = post.rtA.height;
    post.quad.material = post.matBlur;
    post.matBlur.uniforms.tDiffuse.value = post.rtA.texture;
    post.matBlur.uniforms.uDir.value.set(1 / w, 0);
    renderer.setRenderTarget(post.rtB);
    renderer.render(post.scene, post.cam);

    post.matBlur.uniforms.tDiffuse.value = post.rtB.texture;
    post.matBlur.uniforms.uDir.value.set(0, 1 / h);
    renderer.setRenderTarget(post.rtA);
    renderer.render(post.scene, post.cam);
  }

  post.quad.material = post.matComp;
  post.matComp.uniforms.tDiffuse.value = post.rtScene.texture;
  post.matComp.uniforms.tBloom.value = post.bloom ? post.rtA.texture : post.black;
  post.matComp.uniforms.uBloom.value = post.bloom ? 0.62 : 0.0;
  post.matComp.uniforms.uFlash.value = flashAmt;
  post.matComp.uniforms.uFlashCol.value.copy(flashCol);
  renderer.setRenderTarget(null);
  renderer.render(post.scene, post.cam);
}

/* ------------------------------------------------------------ state */
const S = {
  mode: 'flat', view: 'flat',
  z: 0, M: 210, x: 0, lanes: 3, targetLane: 1, lane: 1,
  y: 0, vy: 0, air: false,
  pitch: 0, roll: 0, susp: 0, suspV: 0,
  throttle: 0, brake: 0, brakeK: 0, throttleHeld: 0, redline: false, releasedAt: -9,
  gateT: 0, gateTo: 'flat', gateSeg: null, lastGateZ0: -1,
  immune: 0, gatesCrossed: 0,
  deadT: 0, deadReason: '', slowmo: 1, freeze: 0, kissSlowT: 0,
  lastCrestIdx: 0, kisses: 0, kissChain: 0, bestKissChain: 0,
  coins: 0, combo: 0, comboT: 0, bestCombo: 0,
  nextMilestone: 500, shake: 0, chasing: false,
  biome: 0, flashAmt: 0, flashCol: new THREE.Color(1, 1, 1),
  score: 0, paused: false, revived: 0, tutStep: 0, tutT: 0,
  stat: { dist: 0, coins: 0, kiss: 0, near: 0, gate: 0, boost: 0, chain: 0, bar: 0, gap: 0, land: 0, wall: 0 },
  reviveZ: 0, reviveM: 0, reviveLanes: 3,
  pitchVel: 0, landDiff: 0, microAir: false,
  jetT: 0, jetY: 0, boostT: 0, boostMeter: 0, boostReady: false,
  atTitle: false,
  cond: 100, seizeT: 0, seizeReason: '', dmgFlash: 0, stallT: 0, smokeT: 0,
  kick: 0, kickX: 0, kickY: 0,
  mortarT: 0, mortarReach: 0, springT: 0, magnetT: 0, earned: 0,
  rules: 'survival', ramp: 1,
  flyT: 0, flyPhase: '', flyMul: 2, flyPitch: 0, flyRings: 0, flyRoute: null,
  flyBank: 0, flyLift: 0,
  restT: 0, restZ: -1, nextRestGate: 5, neglect: 0, wobbleT: 0, codes: 0, restDue: false,
  restStationX: 0, restStationZ: 0, restPhase: '',
  beamT: 0, beamLane: 0, beamZ: 0,
  runT: 0, ghostRec: null, ghost: null, ghostZ: 0, ghostDelta: 0, ghostAhead: false,
  daily: null,
};

const SAVE_KEY = 'hdr_stage3_v1';
const save = {
  best: 0, bestScore: 0, coins: 0, runs: 0, bestCombo: 0, bestKiss: 0,
  level: 0, mult: 1.0, missions: null,
  vehicle: 'scrapper', owned: ['scrapper'], route: 'green',
  tut: { move: 0, throttle: 0, crest: 0, revive: 0, fall: 0, wall: 0, arch: 0, fly: 0 },
  recent: [],
  freeRevive: 1,
  sound: true, music: true, haptics: true,
  // honours the OS "reduce motion" setting as the DEFAULT, not as an override:
  // the player can still turn it back up, they just should not have to
  motion: 100,
  // one distance-over-time trace per route: your own best run, to race
  ghosts: {},
  // { key, played, score, dist } for today's seeded run
  daily: null,
  // a forgiving streak — see bumpStreak()
  streak: { n: 0, best: 0, last: '', freezes: 2 },
  // { vehicleId: { eng, sus, cha } } — upgrades are per vehicle, not per account
  up: {},
  boostLvl: 0,
  gear: { mortar: 0, spring: 0, magnet: 0 },
  rules: 'survival',
  // best per ruleset — a Rush Hour distance and a Survival one are not
  // comparable numbers and should never share a leaderboard
  bestBy: {},
};
/* ============================================================ THE SHARE

   A spoiler-free, gate-by-gate result line for the daily run.

   Wordle's entire distribution engine was a text grid, and the reason it
   worked is exactly the reason it works here: everyone played the SAME thing,
   so a result is a claim other people can measure themselves against. That
   property is only available on a seeded run, which is why this exists on the
   daily and nowhere else.

   It is also the cheapest user acquisition available to a game with no
   marketing budget: no art, no video, no link preview, just a line of text
   that means something to anyone who played today. */
function shareText() {
  const st = dailyState();
  const grid = (S.gateLog || []).join('') || '\u00B7';
  return 'HILL DOWN \u00b7 ' + st.plan.mod.name + '\n'
    + grid + '\n'
    + S.score.toLocaleString() + ' \u00b7 ' + Math.round(S.z) + ' m'
    + (S.faults === 0 ? ' \u00b7 clean' : ' \u00b7 ' + S.faults + ' faults');
}
function doShare() {
  const t = shareText();
  const done = () => { banner('COPIED', 'good'); audio.chime(5); };
  // navigator.share first (it is the one that actually spreads), clipboard as
  // the fallback, and a visible failure rather than a silent one
  if (navigator.share) {
    navigator.share({ text: t }).then(done).catch(() => {
      if (navigator.clipboard) navigator.clipboard.writeText(t).then(done).catch(() => {});
    });
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(t).then(done).catch(() => banner('COPY BLOCKED', 'bad'));
  } else banner('COPY BLOCKED', 'bad');
}

/* ============================================================ THE VERDICT

   One sentence, naming the largest single thing that cost this run.

   This is the most important text in the game and it is deliberately not
   encouragement. "You were so close" is folklore: the only counterbalanced
   experiment on near-misses in a video game found NO effect on the urge to
   continue and significantly more frustration than a narrow win. What does
   drive a next run is knowing what you did wrong — attribution to self is
   what makes the retry feel like a plan rather than another go on the wheel.

   So the verdict is ordered by what actually cost the most, checked against
   the run's own numbers, and it always names something the player controls. */
function runVerdict() {
  const lost = Math.round(S.chainVal * comboMul() * CFG.chainUnit);
  if (lost > 400 && S.combo >= 4) {
    return 'You died holding a ' + S.combo + '× chain — ' + lost.toLocaleString()
      + ' unbanked. The next gate would have paid it.';
  }
  if (unlocked('faults') && S.faults >= 5) {
    const worst = Object.keys(S.faultKind).sort((a, b) => S.faultKind[b] - S.faultKind[a])[0];
    const NAME = { land: 'landings', hit: 'obstacles', clip: 'clipping past things',
      stall: 'stalls on the climbs' };
    return S.faults + ' faults, mostly ' + (NAME[worst] || 'contact')
      + '. A clean run beats a long one.';
  }
  if (rulesById(S.rules).condition && S.cond <= 25) {
    return 'You finished on ' + Math.round(S.cond) + '% condition. Damage costs '
      + 'you top speed, and top speed is your score rate.';
  }
  const avgM = S.z > 200 ? S.flow / S.z : 0;
  if (avgM > 0 && avgM < 1.9) {
    return 'You averaged ×' + avgM.toFixed(1) + ' on the rate. Momentum IS the '
      + 'multiplier — the crests are where you keep it.';
  }
  if (S.banked > 0 && S.gatesCrossed >= 2) {
    return 'Banked ' + Math.round(S.banked).toLocaleString() + ' across '
      + S.gatesCrossed + ' gates. Chain further between them and that number doubles.';
  }
  return 'Chain clean events together, then cross a gate to bank them.';
}

/* ============================================================ UNLOCKS

   Progressive disclosure, and this is the highest-leverage change in the
   whole redesign for first-session retention.

   The working-memory budget for a player in learning mode is about THREE
   items. Session one was presenting eleven: two control schemes, the Gate,
   momentum, condition, two modes, coins, upgrades, consumables, a mid-run
   shop and a daily run. Nothing in the research supports shipping that, and
   the fix is not a better tutorial — CHI 2012 (n=45,318, three games, eight
   conditions) found NO evidence that restricting player freedom helps in any
   of them, and Zynga measured a 25% funnel improvement from DELETING two
   tutorial steps.

   So run one is: drive, run, cross the Gate. Three things. Everything else
   arrives when there is room for it, each with a reason to notice it.

   The counts are runs COMPLETED, not sessions, because a run is the unit the
   player experiences. Rush Hour appears at 4 — after the player has felt the
   ramp exist — and the shop opens at 3 with a grant attached, so first shop
   contact is a giving event rather than an asking one. */
const UNLOCKS = {
  chain:   0,   // the core loop. Present from the very first metre
  gate:    0,
  faults:  1,   // the second axis, once the first run has produced some
  shop:    3,   // and it opens with a gift — see grantOnUnlock
  gear:    5,   // consumables: a third currency-like idea, so it waits
  modes:   4,   // "Rush Hour" and "Survival Drive" mean nothing on run one
  daily:   3,   // a RETURN hook. Its whole value is being new tomorrow
  rest:    6,   // the mid-run shop is the worst possible session-one modal
  missions: 2,
};
function unlocked(k) {
  // the daily itself is exempt: someone arriving on a shared seed link should
  // land in the run they were sent, not in a locked menu
  if (S.daily) return true;
  return (save.runs || 0) >= (UNLOCKS[k] === undefined ? 0 : UNLOCKS[k]);
}
/* Fires once, the run AFTER the threshold is crossed, so the unlock is a
   thing that happens to you rather than a thing you find in a menu. */
function announceUnlocks() {
  save.seen = save.seen || {};
  const news = [];
  for (const k of Object.keys(UNLOCKS)) {
    if (!unlocked(k) || save.seen[k]) continue;
    save.seen[k] = 1;
    if (UNLOCKS[k] > 0) news.push(k);
  }
  if (!news.length) { writeSave(); return; }
  const LBL = {
    faults: ['CLEAN DRIVING COUNTS', 'Faults are tracked now. Two scores: one for how far, one for how well.'],
    missions: ['MISSIONS', 'Three at a time — one for a short run, one for a long one.'],
    shop: ['THE GARAGE IS OPEN', 'Have 150 coins on the house. Spend them on anything.'],
    daily: ['THE DAILY RUN', 'One route, one attempt, the same for everyone today.'],
    modes: ['RUSH HOUR UNLOCKED', 'No damage, but the road speeds up until it is unrecognisable.'],
    gear: ['GEAR UNLOCKED', 'Mortars, springs and magnets. Buy them in the garage.'],
    rest: ['REST STOPS', 'Every fifth gate now has somewhere to pull in.'],
  };
  // one at a time: a stack of five unlock cards is the bloat this avoids
  const k = news[0];
  if (k === 'shop') { save.coins += 150; }
  if (LBL[k]) pendingUnlock = { title: LBL[k][0], body: LBL[k][1] };
  writeSave();
}
let pendingUnlock = null;

function loadSave() {
  try { const raw = localStorage.getItem(SAVE_KEY); if (raw) Object.assign(save, JSON.parse(raw)); }
  catch (e) { /* blocked storage — run without it */ }
  normalizeSave();
}
/* Fill defaults and repair shapes. Split out of loadSave so a save merged in
   from the cloud goes through exactly the same checks as one read from disk. */
function normalizeSave() {
  if (!save.missions || !save.missions.length) save.missions = rollMissions(save.level, Math.random);
  if (!save.owned || save.owned.indexOf('scrapper') < 0) save.owned = ['scrapper'];
  if (!save.tut) save.tut = {};
  for (const k of ['move','throttle','crest','revive','fall','wall','arch','fly'])
    if (save.tut[k] === undefined) save.tut[k] = 0;
  if (!Array.isArray(save.recent)) save.recent = [];
  for (const k of ['sound', 'music', 'haptics']) if (save[k] === undefined) save[k] = true;
  if (!save.ghosts || typeof save.ghosts !== 'object') save.ghosts = {};
  if (!save.up || typeof save.up !== 'object') save.up = {};
  for (const v of VEHICLES) {
    if (!save.up[v.id]) save.up[v.id] = {};
    for (const t of UP_TRACKS) if (!save.up[v.id][t.id]) save.up[v.id][t.id] = 0;
  }
  if (typeof save.boostLvl !== 'number') save.boostLvl = 0;
  if (!RULES[save.rules]) save.rules = 'survival';
  if (!save.bestBy || typeof save.bestBy !== 'object') save.bestBy = {};
  for (const k of Object.keys(RULES)) if (!save.bestBy[k]) save.bestBy[k] = { dist: 0, score: 0 };
  save.boostLvl = clamp(save.boostLvl, 0, BOOST_TIERS.length - 1);
  if (!save.gear || typeof save.gear !== 'object') save.gear = {};
  for (const g of GEAR) if (typeof save.gear[g.id] !== 'number') save.gear[g.id] = 0;
  if (!save.streak || typeof save.streak !== 'object') save.streak = { n: 0, best: 0, last: '', freezes: 2 };
  if (save.streak.freezes === undefined) save.streak.freezes = 2;
  if (save.motion === undefined) {
    const shy = typeof matchMedia === 'function'
      && matchMedia('(prefers-reduced-motion: reduce)').matches;
    save.motion = shy ? 0 : 100;
  }
}
function writeSave() {
  // v: schema version (see savesync.js). savedAt: lets a merge tell which of
  // two otherwise equal saves is the later one.
  save.v = SAVE_SCHEMA;
  save.savedAt = Date.now();
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------ platform services
   Cloud save, update state and the review prompt all arrive through
   platform.js. Nothing here may assume they exist: off the phone every call
   resolves { ok: false } and the game plays exactly as before. */
let cloud = null;
function cloudSnapshot() {
  const o = JSON.parse(JSON.stringify(save));
  delete o.inflight;                    // a checkpoint is per-device and transient
  delete o.ghosts;                      // ~12k numbers; a ghost is per-device and cheap to lose
  return o;
}
function applyMergedSave(m) {
  Object.assign(save, m);
  normalizeSave();
  writeSave();
  if (typeof paintMeta === 'function') paintMeta();
}
function paintPlatformChips() {
  const c = document.getElementById('cloudChip'), u = document.getElementById('updateChip');
  if (c) {
    const st = cloud ? cloud.status : 'off';
    const label = { signedOut: '\u2601 SIGN IN TO BACK UP', syncing: '\u2601 SYNCING\u2026', synced: '\u2601 BACKED UP',
      error: '\u2601 BACKUP PAUSED', needsUpdate: '\u2601 UPDATE TO SYNC' }[st];
    c.hidden = !label;
    if (label) { c.textContent = label; c.dataset.state = st; }
  }
  if (u) {
    const us = platform.updateState;
    u.hidden = !(us && us.state === 'available');
    if (!u.hidden) u.textContent = 'UPDATE' + (us.daysLeft !== null && us.daysLeft !== undefined ? ' \u00B7 ' + us.daysLeft + ' DAYS LEFT' : '');
  }
}
function startPlatform() {
  cloud = createCloudSync({
    platform, getSave: cloudSnapshot, applySave: applyMergedSave,
    onStatus: () => paintPlatformChips(),
  });
  platform.updateState = null;
  platform.on('update', (st) => { platform.updateState = st; paintPlatformChips(); });
  platform.on('auth', () => { if (cloud) cloud.pull(true); });
  platform.init().then((ok) => {
    if (!ok) return;
    if (cloud) cloud.pull(true);
    if (platform.has('update')) platform.update.state().then((r) => {
      if (r.ok) { platform.updateState = r.data; paintPlatformChips(); }
    });
  });
  const chipCloud = document.getElementById('cloudChip'), chipUp = document.getElementById('updateChip');
  if (chipCloud) chipCloud.addEventListener('click', (e) => {
    e.stopPropagation();
    if (cloud.status === 'signedOut' || cloud.status === 'error') cloud.signIn();
    else if (cloud.status === 'needsUpdate' && platform.has('update')) platform.update.start();
  });
  if (chipUp) chipUp.addEventListener('click', (e) => { e.stopPropagation(); platform.update.start(); });
}
/* One review prompt per 60 days, only at a peak: a new best after the player
   has played enough to have an opinion. The native side (Play In-App Review)
   applies its own quota on top, so this is a request, never a guarantee. */
const REVIEW_MIN_RUNS = 6, REVIEW_GAP_MS = 60 * 24 * 3600 * 1000;
function maybeAskReview(isBest) {
  if (!isBest || save.runs < REVIEW_MIN_RUNS || !platform.has('review')) return;
  const last = typeof save.reviewAskedAt === 'number' ? save.reviewAskedAt : 0;
  if (Date.now() - last < REVIEW_GAP_MS) return;
  save.reviewAskedAt = Date.now();
  writeSave();
  setTimeout(() => { if (S.mode === 'dead') platform.review.request(); }, 2200);
}

let hud = {};

function resetRun() {
  S.mode = 'flat'; S.view = 'flat'; S.z = 20; S.M = 210; S.x = 0;
  S.lanes = 3; S.targetLane = 1; S.lane = 1;
  S.y = 0; S.vy = 0; S.air = false; S.pitch = 0; S.roll = 0; S.susp = 0; S.suspV = 0;
  S.throttle = 0; S.brake = 0; S.brakeK = 0; S.throttleHeld = 0; S.redline = false; S.releasedAt = -9;
  S.gateT = 0; S.lastGateZ0 = -1; S.immune = 0; S.gatesCrossed = 0;
  S.deadT = 0; S.deadReason = ''; S.slowmo = 1; S.freeze = 0; S.kissSlowT = 0;
  S.lastCrestIdx = 0; S.kisses = 0; S.kissChain = 0; S.bestKissChain = 0;
  S.coins = 0; S.combo = 0; S.comboT = 0; S.bestCombo = 0;
  S.chainZ = 0; S.chainVal = 0; S.banked = 0; S.line = 0;
  S.faults = 0; S.faultKind = {}; S.lastFaultZ = 0;
  S.gateLog = []; S.lastLogFaults = 0;
  S.buff = ''; S.buffT = 0; S.coyoteT = 0; S.landT = 0;
  S.nextMilestone = 500; S.shake = 0; S.chasing = false; S.flashAmt = 0;
  S.score = 0; S.flow = 0; S.paused = false; S.revived = 0; S.tutStep = 0; S.tutT = 0;
  S.stat = { dist: 0, coins: 0, kiss: 0, near: 0, gate: 0, boost: 0, chain: 0,
    bar: 0, gap: 0, land: 0, wall: 0, fix: 0, dmg: 0, clean: 0,
    mortar: 0, spring: 0, magnet: 0, fly: 0, ring: 0, code: 0, rest: 0,
    banked: 0, bank: 0, bankone: 0, fault: 0, line: 0, clean1k: 0 };
  S.cond = CFG.condMax; S.seizeT = 0; S.seizeReason = ''; S.dmgFlash = 0;
  S.stallT = 0; S.smokeT = 0; S.kick = 0;
  S.runT = 0; S.ghostRec = []; S.ghostZ = 0; S.ghostDelta = 0; S.ghostAhead = true;
  S.mortarT = 0; S.springT = 0; S.magnetT = 0;
  S.rules = save.rules; S.ramp = 1;
  S.restT = 0; S.restZ = -1; S.nextRestGate = 5; S.neglect = 0; S.wobbleT = 0;
  S.restDue = false; S.restPhase = '';
  if (storeRig) storeRig.visible = false;
  document.body.classList.remove('instore');
  S.codes = 0; S.beamT = 0; S.beamZ = 0;
  if (restRig) restRig.visible = false;
  if (beamRig) beamRig.visible = false;
  document.body.classList.remove('resting', 'wobbly');
  if (hud.rest) hud.rest.classList.remove('show');
  S.flyT = 0; S.flyPhase = ''; S.flyRings = 0; S.flyRoute = null;
  S.flyPitch = 0; S.flyBank = 0; S.flyLift = 0;
  if (flyContent) for (const l of flyContent.launches) l.used = false;
  if (glider) glider.visible = false;
  if (hud.flyWrap) hud.flyWrap.classList.remove('show');
  document.body.classList.remove('flying');
  document.body.classList.toggle('rush', S.rules === 'rush');
  S.ghost = S.daily ? null : ghostFor(save.route);
  CFG.dailyNoBoost = false;
  if (ghostCar) ghostCar.visible = false;
  S.reviveZ = 20; S.reviveM = 210; S.reviveLanes = 3;
  S.pitchVel = 0; S.landDiff = 0; S.microAir = false;
  S.jetT = 0; S.jetY = 0; S.boostT = 0; S.boostMeter = 0; S.boostReady = false;
  showTitle(false);
  if (jetRig) jetRig.visible = false;
  hud.jet.classList.remove('show');
  hud.attitude.classList.remove('show');
  applyVehicle(save.vehicle);
  CFG.speedScale = speedScale();
  paintGear();
  hud.pause.classList.remove('show');
  hud.tut.classList.remove('show');
  verb.seen.clear(); verb.cur = null; if (hud.verb) hud.verb.classList.remove('show');
  paintMissions();

  for (const o of flatContent.obs) {
    o.hit = false; o.scored = false; o.clipped = false;
    if (o.mesh) o.mesh.visible = true;
  }
  for (let i = 0; i < flatContent.coins.length; i++) {
    const c = flatContent.coins[i]; c.taken = false; c.gone = false;
    setInstance(coinMesh, i, c.x, c.wy, c.z, 1);
  }
  coinMesh.instanceMatrix.needsUpdate = true;
  for (const o of flatContent.obs) {
    if (o.kind !== 'block') continue;
    setInstance(blockMesh, o.inst, o.x, heightAt(route, o.z) + 0.88, o.z, 1);
    if (blockBand) setInstance(blockBand, o.inst, o.x, heightAt(route, o.z) + 1.52, o.z, 1);
  }
  blockMesh.instanceMatrix.needsUpdate = true;
  if (blockBand) blockBand.instanceMatrix.needsUpdate = true;
  for (const r of gradeContent.rocks) { r.hit = false; if (r.mesh) r.mesh.visible = true; }
  for (const b of gradeContent.boosts) { b.taken = false; if (b.mesh) b.mesh.visible = true; }
  for (const c of gradeContent.chasers) { c.active = false; c.z = c.seg.z0 - 30; if (c.mesh) c.mesh.visible = false; }
  for (const r of gradeContent.ramps) r.used = false;
  for (const f of gradeContent.fallers) {
    f.state = 'idle'; f.t = 0;
    if (f.mesh) f.mesh.visible = false;
    if (f.shadow) { f.shadow.visible = false; f.shadow.material.opacity = 0; }
  }
  for (const a of gradeContent.arches) a.scored = false;
  for (const w of gradeContent.walls) { w.broken = false; w.warned = false; if (w.mesh) w.mesh.visible = true; }
  for (const j of flatContent.jets) { j.taken = false; if (j.mesh) j.mesh.visible = true; }
  for (const f of flatContent.fixes) { f.taken = false; if (f.mesh) f.mesh.visible = true; }

  hud.card.classList.remove('show');
  hud.dead.classList.remove('show');
  hud.chase.style.opacity = '0';
  setBiome(0, true);
  audio.music.setBiome(0); audio.music.start();
  paintMeta();
}

/* ------------------------------------------------------------ difficulty
   A light, honest DDA. It scales how fast the world comes at you and nothing
   else — every fairness rule (sight budget, climb validator, chasm reach) is
   derived from the *maximum* legal speed, so a slower player simply gets more
   margin. Difficulty is never faked and no rule is bent. */
function skillOf() {
  if (!save.recent.length) return 0.5;
  let sum = 0;
  for (const d of save.recent) sum += d;
  return clamp((sum / save.recent.length) / 2200, 0.12, 1);
}
function speedScale() { return 0.88 + skillOf() * 0.26; }   // 0.88 .. 1.14

function recordRun(dist) {
  save.recent.push(Math.round(dist));
  while (save.recent.length > 6) save.recent.shift();
}

/* ============================================================ THE RATING

   Rank on the MEAN OF THE LAST FIVE RUNS, not on the best one ever.

   A max-of-N leaderboard over procedurally generated content does not rank
   skill. It ranks luck tolerance and patience: the optimal strategy becomes
   maximum greed plus restarting anything that is not a perfect seed, which is
   exactly what happened to Spelunky's all-time score board and exactly what
   made most of its seeds unplayable for people chasing it.

   A rolling mean cannot be farmed that way. Suiciding a bad run makes your
   number worse, so every run counts — which is also, not coincidentally, a
   retention property. The best-ever figure stays as a trophy; it is simply
   not what you are ranked on. */
function recordScore(sc) {
  if (!Array.isArray(save.recentScore)) save.recentScore = [];
  save.recentScore.push(Math.round(sc));
  while (save.recentScore.length > 5) save.recentScore.shift();
}
function rating() {
  const r = save.recentScore;
  if (!r || !r.length) return 0;
  let sum = 0; for (const v of r) sum += v;
  return Math.round(sum / r.length);
}
/* How many of the five are in yet — an incomplete rating must say so, or the
   number reads as a verdict when it is still a sample of one. */
function ratingN() { return (save.recentScore || []).length; }

/* ------------------------------------------------------------ vehicles */
let carPaintMat = null;
const vehicleById = (id) => VEHICLES.filter((v) => v.id === id)[0] || VEHICLES[0];

function applyVehicle(id) {
  const v = vehicleById(id);
  // each upgrade level is a modest step. Five levels of everything is roughly
  // a 30-40% swing — enough to feel, nowhere near enough to trivialise a
  // route, because the fairness validators are all derived from the BASE car
  // and a validated climb must stay winnable in a stock vehicle
  const eng = upLevel(id, 'eng'), sus = upLevel(id, 'sus'), cha = upLevel(id, 'cha');
  CFG.laneRate = v.lane * (1 + sus * 0.055);
  CFG.climbEngine = v.climb * (1 + eng * 0.05);
  CFG.engine = CFG.engineBase * (1 + eng * 0.045);
  CFG.jumpV = v.jump;
  CFG.dragK = v.drag * (1 - eng * 0.015);
  CFG.landClean = CFG.landCleanBase * (1 + sus * 0.09);   // a wider "perfect" window
  CFG.condMax = 100 + cha * 8;
  CFG.armour = (v.armour === undefined ? 1 : v.armour) * (1 - cha * 0.07);
  CFG.boostTime = BOOST_TIERS[clamp(save.boostLvl, 0, BOOST_TIERS.length - 1)].t;
  if (carPaintMat) carPaintMat.color.setHex(v.color).convertSRGBToLinear();
  return v;
}

/* ------------------------------------------------------------ missions */
function bumpStat(metric, n) {
  S.stat[metric] = (S.stat[metric] || 0) + (n === undefined ? 1 : n);
  let changed = false;
  for (const m of save.missions) {
    if (m.done) continue;
    const def = missionDef(m.id);
    if (!def || def.metric !== metric) continue;
    const val = def.per ? S.stat[metric] : m.progress + (n === undefined ? 1 : n);
    m.progress = def.per ? Math.max(m.progress, val) : val;
    if (m.progress >= m.goal) { m.done = true; changed = true; missionCleared(m, def); }
  }
  if (changed) paintMissions();
}
function setStatMax(metric, value) {
  if (value <= (S.stat[metric] || 0)) return;
  S.stat[metric] = value;
  for (const m of save.missions) {
    if (m.done) continue;
    const def = missionDef(m.id);
    if (!def || def.metric !== metric) continue;
    m.progress = Math.max(m.progress, value);
    if (m.progress >= m.goal) { m.done = true; missionCleared(m, def); }
  }
  paintMissions();
}

function missionCleared(m, def) {
  banner('MISSION CLEAR', 'good');
  popText(def.text(m.goal), null, 'gold');
  audio.chime(5);
  if (save.missions.every((x) => x.done)) setTimeout(levelUp, 900);
  writeSave();
}

function levelUp() {
  save.level += 1;
  save.mult = +(1 + save.level * 0.1).toFixed(2);
  save.missions = rollMissions(save.level, Math.random);
  writeSave();
  banner('LEVEL ' + save.level + '  ·  ×' + save.mult.toFixed(1), 'good');
  audio.chime(6);
  paintMissions(); paintMeta();
}

/* Condition is worth up to +50% of everything else you did. This is the line
   that turns a nice mechanic into the game's whole thesis: a fast, careless
   3 km scores less than a careful 2.6 km, so the leaderboard is a list of
   people who looked after their vehicle rather than people who got lucky. */
function condBonusMul() { return 1 + CFG.condBonus * condK(); }

/* ============================================================ THE SCORE

   Rewritten, and this is the heart of the redesign.

   The old score was `distance + a few event bonuses`. Distance dominated it,
   and distance is monotone in the speed ramp — which means the RAMP was doing
   the scoring, not the player. Two people who drove identically for three
   kilometres scored the same whether either of them drove well.

   Now score is earned per metre at a rate set by how fast you are going:

       flow  = SUM over the run of  (metres * (1 + M/250))

   accrued live in updateFlow(). That one line ties the two halves of the game
   together. A climb is no longer merely a survival cost, it is a tax on your
   multiplier; the flat is where you rebuild it; and Crest Kiss and Redline
   stop being flavour and become how you refuse to pay the tax.

   On top of flow sits BANKED chain — the only part of the score you had to
   make a decision to keep. Everything else is arithmetic; that number is the
   game. */
function runScore() {
  const st = S.stat;
  const events = st.coins * 8 + st.kiss * 60 + st.gate * 40 + st.boost * 25;
  const raw = S.flow + S.banked + events + S.z * 0.15;
  return Math.floor(raw * save.mult * condBonusMul());
}
/* Accrued every step, because it depends on speed at the moment it is earned.
   Deliberately NOT scaled by the ramp: the ramp already moves you further per
   second, so ramping the rate as well would pay twice for the same thing. */
function updateFlow(dz) {
  if (dz <= 0 || S.mode === 'dead' || S.atTitle) return;
  S.flow += dz * momMul();
  // the fast line: precision pays continuously, and costs zero obstacle
  // spacing budget, which is exactly what Rush Hour needs at 3x where
  // fairness FORCES long empty gaps between decisions
  if (S.line > 0) S.flow += dz * S.line * CFG.lineBonus;
}

/* ------------------------------------------------------------ biome blend */
const biomeCur = {
  top: new THREE.Color(), mid: new THREE.Color(), low: new THREE.Color(),
  sun: new THREE.Color(), sunDir: new THREE.Vector3(0, 1, 0), cloud: 0.5,
  fog: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(),
  fogNear: 100, fogFar: 400, hemiInt: 0.5, sunInt: 2.5, exposure: 1.0,
};
let biomeTarget = 0;

function setBiome(i, instant) {
  biomeTarget = i;
  S.biome = i;
  if (scene && envMaps[i]) scene.environment = envMaps[i];
  if (instant) blendBiome(1);
}

function blendBiome(k) {
  const b = BIOMES[biomeTarget], c = biomeCur;
  c.top.lerp(new THREE.Color(b.skyTop).convertSRGBToLinear(), k);
  c.mid.lerp(new THREE.Color(b.skyMid).convertSRGBToLinear(), k);
  c.low.lerp(new THREE.Color(b.skyLow).convertSRGBToLinear(), k);
  c.sun.lerp(new THREE.Color(b.sunCol).convertSRGBToLinear(), k);
  c.sunDir.lerp(new THREE.Vector3(b.sunDir[0], b.sunDir[1], b.sunDir[2]).normalize(), k);
  c.fog.lerp(new THREE.Color(b.fog).convertSRGBToLinear(), k);
  c.hemiSky.lerp(new THREE.Color(b.hemiSky).convertSRGBToLinear(), k);
  c.hemiGround.lerp(new THREE.Color(b.hemiGround).convertSRGBToLinear(), k);
  c.cloud = lerp(c.cloud, b.cloud, k);
  c.fogNear = lerp(c.fogNear, b.fogNear, k);
  c.fogFar = lerp(c.fogFar, b.fogFar, k);
  c.hemiInt = lerp(c.hemiInt, b.hemiInt, k);
  c.sunInt = lerp(c.sunInt, b.sunInt, k);
  c.exposure = lerp(c.exposure, b.exposure, k);

  skyMat.uniforms.uTop.value.copy(c.top);
  skyMat.uniforms.uMid.value.copy(c.mid);
  skyMat.uniforms.uLow.value.copy(c.low);
  skyMat.uniforms.uSun.value.copy(c.sun);
  skyMat.uniforms.uSunDir.value.copy(c.sunDir);
  skyMat.uniforms.uCloud.value = c.cloud;

  scene.fog.color.copy(c.fog);
  scene.fog.near = c.fogNear;
  scene.fog.far = c.fogFar;
  hemiLight.color.copy(c.hemiSky);
  hemiLight.groundColor.copy(c.hemiGround);
  hemiLight.intensity = c.hemiInt;
  sunLight.color.copy(c.sun);
  sunLight.intensity = c.sunInt;
  if (post.matComp) post.matComp.uniforms.uExposure.value = c.exposure;
  // with the composer bypassed the biome key has to reach the renderer
  // directly, or the routes all render flat
  if (renderer && !post.enabled) renderer.toneMappingExposure = c.exposure;

  const dusk = BIOMES[biomeTarget].id === 'ridge';
  for (const beam of headBeams) beam.visible = dusk;
}

/* ------------------------------------------------------------ input */
const keys = {};
let touchStart = null;
let swipeLockAt = 0;
const pedal = { left: false, right: false };

function bindInput(el) {
  window.addEventListener('keydown', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].indexOf(e.key) >= 0) e.preventDefault();
    if (keys[e.key]) return;
    keys[e.key] = true; onPress(e.key);
  });
  window.addEventListener('keyup', (e) => { keys[e.key] = false; });

  /* SWIPES COMMIT ON THRESHOLD CROSSING, NOT ON RELEASE.

     This was the single largest latency defect in the game and it was free to
     fix. Waiting for `touchend` adds the whole remaining duration of the thumb
     gesture — 80 to 180 ms — to every lane change, on top of the display and
     render pipeline. Nobody experiences that as "the swipe recogniser is
     conservative"; they experience it as the car being slow.

     Committing the instant the finger crosses the distance threshold puts the
     lane change on the same frame as the player's intent. A short lockout
     stops one continuous flick registering as two lanes, and a tap in the left
     or right third is accepted as a redundant lane input, because a meaningful
     fraction of players tap rather than swipe and there is no reason to
     punish them for it. */
  el.addEventListener('touchstart', (e) => {
    const t = e.changedTouches[0];
    if (S.atTitle) { audio.ensure(); return; }   // the title's own buttons handle it
    if (restSkip()) { audio.ensure(); return; }
    touchStart = { x: t.clientX, y: t.clientY, t: performance.now(), done: false };
    if (S.mode === 'grade' || S.mode === 'fly') {
      if (t.clientX < window.innerWidth / 2) pedal.left = true; else pedal.right = true;
    }
    if (S.mode === 'dead' && S.deadT > retryLock()) { openGarage(false); resetRun(); }
    audio.ensure();
  }, { passive: true });

  el.addEventListener('touchmove', (e) => {
    if (!touchStart || touchStart.done) return;
    const now = performance.now();
    if (now - touchStart.t > CFG.swipeMaxT) return;   // a drag, not a flick
    if (now - (swipeLockAt || 0) < CFG.swipeLock) return;
    // getCoalescedEvents matters here: Chrome aligns pointermove to rAF, so a
    // fast flick can arrive as ONE event and the intermediate travel is lost
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStart.x, dy = t.clientY - touchStart.y;
    const need = window.innerWidth * CFG.swipeMin;
    if (Math.abs(dx) > need && Math.abs(dx) > Math.abs(dy) * 1.5) {
      onPress(dx > 0 ? 'ArrowRight' : 'ArrowLeft');
      touchStart.done = true; swipeLockAt = now;
    } else if (-dy > need && -dy > Math.abs(dx) * 1.5) {
      onPress('ArrowUp');
      touchStart.done = true; swipeLockAt = now;
    }
  }, { passive: true });

  el.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0];
    if (S.mode === 'grade' || S.mode === 'fly') {
      if (t.clientX < window.innerWidth / 2) pedal.left = false; else pedal.right = false;
    }
    if (!touchStart) return;
    if (!touchStart.done && performance.now() - touchStart.t < 300) {
      const dx = t.clientX - touchStart.x, dy = t.clientY - touchStart.y;
      if (Math.hypot(dx, dy) < 20 && S.mode === 'flat') {
        // a tap, not a swipe. Left third / right third change lane; the middle
        // jumps. Free to support, and it catches every player who taps.
        const third = window.innerWidth / 3;
        if (t.clientX < third) onPress('ArrowLeft');
        else if (t.clientX > third * 2) onPress('ArrowRight');
        else onPress('ArrowUp');
      }
    }
    touchStart = null;
  }, { passive: true });

  el.addEventListener('touchcancel', () => { pedal.left = pedal.right = false; touchStart = null; }, { passive: true });
  el.addEventListener('mousedown', () => {
    audio.ensure();
    if (S.atTitle) return;
    if (restSkip()) return;
    if (S.mode === 'dead' && S.deadT > retryLock()) { openGarage(false); resetRun(); }
  });
}

/* Restart tempo is where "one more run" dies, so non-interactive time is a
   budget (about 2 s), and these two are how the game stays inside it.

   retryLock: the seconds after a crash before a tap restarts. The lock exists
   so a panicked tap on the crash frame cannot skip the summary; it does not
   need to be long. With a revive on offer it was 2.6 s, which made "start
   over" the slowest button in the game for exactly the players who were about
   to spend coins. The CONTINUE card is up at 0.43 s, so 1.4 s is still time to
   read it. */
function retryLock() { return canRevive() ? 1.4 : 0.9; }

/* restSkip: the pull-in is a fixed 2.2 s of driving toward a shop the player
   may not want. A tap after the first 0.45 s (so the trigger moment cannot
   skip its own banner) jumps to the store. It lands in the same state the
   timer would have: momentum at the floor updateRest decays it to. */
function restSkip() {
  if (S.mode !== 'rest' || S.restPhase !== 'pullin' || S.restT < 0.45) return false;
  S.M = 60;
  enterStore();
  return true;
}

function onPress(k) {
  audio.ensure();
  // any key is PLAY on the title — a menu you have to aim at is a menu that
  // costs you players
  if (S.atTitle) { if (!hud.garage.classList.contains('show')) resetRun(); return; }
  if (k === 'Escape' || k === 'p' || k === 'P') { togglePause(); return; }
  if (restSkip()) return;
  if (k === 'b' || k === 'B' || k === 'Shift') { fireBoost(); return; }
  if (k === '1') { useGear('mortar', 'single'); return; }
  if (k === '!') { useGear('mortar', 'double'); return; }   // shift-1
  if (k === '2') { useGear('spring', 'single'); return; }
  if (k === '3') { useGear('magnet', 'single'); return; }
  if (k === '4' || k === 'c' || k === 'C') { usePasscode(); return; }
  if (S.mode === 'dead') { if (S.deadT > retryLock()) { openGarage(false); resetRun(); } return; }
  if (S.paused) { togglePause(false); return; }
  /* THE INPUT BUFFER.

     If the player asks for something a few frames before it is legal — a jump
     while still a hair airborne, a lane change during the gate blend — the
     input is remembered rather than dropped, and fired the INSTANT it becomes
     legal. Not at the end of the window: the same window executed eagerly
     feels dramatically snappier than the same window executed late.

     Presses only, never holds. A held throttle must not queue. */
  if (k === 'ArrowLeft' || k === 'a' || k === 'ArrowRight' || k === 'd'
      || k === 'ArrowUp' || k === 'w' || k === ' ') {
    if (S.mode !== 'flat') { S.buff = k; S.buffT = CFG.inputBuf; return; }
    if (!doFlatInput(k)) { S.buff = k; S.buffT = CFG.inputBuf; }
    return;
  }
  if (S.tutKey === 'move') clearTut();
}

/* Returns false when the input could not be honoured, so the caller can
   buffer it. Coyote time lets a jump land just after you leave the ground. */
function doFlatInput(k) {
  if (S.mode !== 'flat') return false;
  if (k === 'ArrowLeft' || k === 'a') {
    S.targetLane = clamp(S.targetLane - 1, 0, S.lanes - 1);
  } else if (k === 'ArrowRight' || k === 'd') {
    S.targetLane = clamp(S.targetLane + 1, 0, S.lanes - 1);
  } else if (k === 'ArrowUp' || k === 'w' || k === ' ') {
    if (S.air && S.coyoteT <= 0) return false;
    S.air = true; S.vy = CFG.jumpV; S.coyoteT = 0;
  }
  if (S.tutKey === 'move') clearTut();
  return true;
}

/* ------------------------------------------------------------ helpers */
/* ------------------------------------------------------------ condition
   One number, 0–100, that decays only through contact and only comes back
   if the player goes and fetches it. Everything the car can do is scaled by
   it — except the brake, which never fades. A wrecked car must always still
   be able to slow down and save itself; anything else turns damage into a
   death sentence issued several seconds in advance, which is not a mechanic,
   it is a loading screen.

   NOTE ON THE FAIRNESS GUARANTEE: the climb validator proves every climb is
   winnable by a HEALTHY car at the weakest legal entry momentum. Damage is
   self-inflicted and repairable, so a wrecked car stalling on a climb is a
   consequence, not an unfair generation. That stall routes into the seizure,
   never into an endless crawl. */
// normalised against the vehicle's OWN ceiling: a chassis upgrade raises max
// condition, and without this the upgraded car would read as damaged at full
const condK = () => clamp(S.cond / (CFG.condMax || 100), 0, 1);
const wearMul = (floor) => floor + (1 - floor) * condK();
const powerMul = () => wearMul(CFG.wearPower);
const climbMul = () => wearMul(CFG.wearClimb);
const momCap = () => CFG.momMax * wearMul(CFG.wearTop);
// `|| 11` would silently turn a genuine rate of 0 back into the default —
// which is exactly how a test that tried to freeze the steering ended up
// measuring nothing at all. Be explicit about the missing case.
const laneRateNow = () =>
  (CFG.laneRate === undefined ? 11 : CFG.laneRate) * wearMul(CFG.wearLane) * neglectLane();

function damage(n, why) {
  // Rush Hour has no condition meter at all — contact is fatal, so there is
  // nothing to wear down
  if (!rulesById(S.rules).condition) return;
  if (S.cond <= 0 || S.seizeT > 0 || S.immune > 0) return;
  const before = S.cond;
  S.cond = clamp(S.cond - n * (CFG.armour || 1) * neglectArmour(), 0, CFG.condMax);
  const lost = Math.round(before - S.cond);
  if (lost > 0) {
    bumpStat('dmg', lost);
    S.dmgFlash = 1;
    popText((why || 'DAMAGE') + '  −' + lost + '%', null, 'dmg');
    audio.buzz(28);
  }
  // crossing a threshold is announced once, not every frame
  const max = CFG.condMax || 100;
  const wasPct = before / max * 100, isPct = S.cond / max * 100;
  if (wasPct > CFG.limpAt && isPct <= CFG.limpAt) {
    banner('ENGINE FAILING', 'bad'); audio.alarm();
  } else if (wasPct > CFG.smokeAt && isPct <= CFG.smokeAt) {
    banner('TAKING DAMAGE', 'bad');
  }
  if (S.cond <= 0) seize('ENGINE SEIZED');
}

function repair(n, why) {
  if (S.cond >= CFG.condMax || S.seizeT > 0) return 0;
  const before = S.cond;
  S.cond = clamp(S.cond + n, 0, CFG.condMax);
  const got = Math.round(S.cond - before);
  if (got > 0 && why) popText(why + '  +' + got + '%', null, 'fix');
  return got;
}

/* The ending the whole system exists to produce: power cuts, the engine
   pours smoke, and the car rolls to a stop under its own dying momentum
   instead of being deleted by a fail state. */
function seize(reason) {
  if (S.seizeT > 0 || S.mode === 'dead') return;
  S.seizeT = CFG.seizeTime;
  S.seizeReason = reason;
  S.cond = 0;
  banner('SEIZED', 'bad');
  audio.seize();
  S.shake = Math.max(S.shake, 0.7);
}

function addM(d, why) {
  S.M = clamp(S.M + d, CFG.momMin, Math.max(momCap(), 0));
  if (why) popText(why, d);
}
/* The ramp multiplies how fast the WORLD goes past you, and deliberately not
   how momentum behaves. Drag, gravity and engine all keep working on the raw
   momentum-speed, so the economy a player has learned in Survival Drive is
   still the economy in Rush Hour — the track simply arrives faster. Scaling
   the momentum equation instead would have made every tuned constant in this
   file wrong at 3x. */
const speed = () => clamp(S.M / CFG.speedK, CFG.vMin, CFG.vMax) * S.ramp * (1 - CFG.brakeBite * (S.mode === 'grade' ? S.brakeK : 0));

/* ============================================================ FEEDBACK

   Rewritten around the single largest controlled result in this area
   (n=1,699, four conditions plus control):

     - Amplified audiovisual effects, applied to everything, LOWERED perceived
       competence by 0.43 SD and did nothing at all for enjoyment or playtime.
     - The same effects made CONTINGENT ON SUCCESS raised competence by 0.45
       and curiosity by 0.29 - and curiosity was the only significant
       predictor of how long people voluntarily kept playing.
     - Randomised effect VARIETY was worth essentially nothing.

   The proposed mechanism for the harm is visual occlusion breaking the
   action-outcome binding: the effects literally get in the way of seeing that
   what you did caused what happened. In portrait, where the readable column
   is barely 15 degrees wide, that mechanism is much worse than average.

   So three rules, enforced here rather than at seventeen call sites:

   1. Routine events are rate-limited. A pop that fires four times a second
      is wallpaper, and wallpaper over the road is worse than wallpaper.
   2. Escalation replaces repetition. The chain is the escalating channel;
      individual links do not each need their own announcement.
   3. Nothing renders over the next second and a half of road. */
let pops = [];
let _popAt = 0;
function popText(label, d, cls) {
  const now = performance.now();
  // 'gold', 'dmg' and 'fix' are outcomes the player MUST see. Everything else
  // is routine and yields to whatever came before it.
  const major = cls === 'gold' || cls === 'dmg' || cls === 'fix' || (d !== null && d <= -30);
  if (!major) {
    if (now - _popAt < 420) return;
    // a small positive award while a chain is running is already being
    // reported by the chain counter; saying it twice is the occlusion
    if (S.combo >= 3 && d !== null && d > 0 && d < 25) return;
  }
  _popAt = now;
  const e = document.createElement('div');
  e.className = 'pop' + (cls ? ' ' + cls : (d < 0 ? ' neg' : ''));
  e.textContent = (d === null ? '' : (d > 0 ? '+' : '') + Math.round(d) + '  ') + label;
  hud.pops.appendChild(e);
  pops.push({ el: e, t: 0 });
  while (pops.length > 4) { const p = pops.shift(); p.el.remove(); }
}
function updatePops(dt) {
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i]; p.t += dt;
    p.el.style.transform = 'translateY(' + (-p.t * 32) + 'px)';
    p.el.style.opacity = String(clamp(1 - p.t / 1.15, 0, 1));
    if (p.t > 1.15) { p.el.remove(); pops.splice(i, 1); }
  }
}
function banner(text, cls) {
  hud.banner.textContent = text;
  hud.banner.className = 'banner show ' + (cls || '');
  clearTimeout(hud._bt);
  hud._bt = setTimeout(() => hud.banner.classList.remove('show'), 1050);
}
function flash(hex, a) {
  S.flashCol.setStyle(hex);
  S.flashAmt = Math.max(S.flashAmt, a);
}

/* Directional camera impulse. dx is in world X (positive = the hit came from
   the player's left), dy vertical. Magnitude is small on purpose — this reads
   as weight, and anything big enough to notice consciously is too big. */
function kick(dx, dy, mag) {
  const n = Math.hypot(dx, dy) || 1;
  S.kickX = (dx / n) * mag;
  S.kickY = (dy / n) * mag;
  S.kick = 1;
}

/* Feedback rate limiter. Past about five discrete pings a second the brain
   stops reading them as individual events and starts reading them as texture,
   so a burst of near misses should not produce a burst of identical pops. */
const _fbAt = {};
function fbAllow(key, minGap) {
  const t = performance.now();
  if (_fbAt[key] && t - _fbAt[key] < (minGap || 200)) return false;
  _fbAt[key] = t;
  return true;
}

function addBoost(n) {
  if (S.boostReady || S.boostT > 0) return;
  S.boostMeter = clamp(S.boostMeter + n, 0, 100);
  if (S.boostMeter >= 100) {
    S.boostReady = true;
    banner('BOOST READY', 'good');
    audio.chime(4);
    audio.buzz([20, 40, 20]);     // the button is now worth a glance
  }
}
function fireBoost() {
  if (!S.boostReady || S.mode === 'dead' || S.paused) return;
  if (CFG.dailyNoBoost) { banner('BOOST WELDED SHUT', 'bad'); return; }
  S.boostReady = false; S.boostMeter = 0; S.boostT = CFG.boostTime;
  // a boost cannot conjure speed the engine no longer has
  S.M = Math.max(S.M, Math.min(CFG.boostM, momCap()));
  flash('#F5C445', 0.3);
  S.shake = Math.max(S.shake, 0.5);
  banner('BOOST', 'good');
  audio.whoosh();
  audio.chime(6);
}

/* ============================================================ THE CHAIN

   The game's central decision, and the one thing it did not have.

   The old combo had three defects, and each of them removed a decision:

   1. It multiplied MOMENTUM. So a chain quietly helped you go faster — it was
      an assist, not a stake. Nothing was ever at risk, so there was never a
      reason to stop.
   2. Its window was 2.4 SECONDS. In Rush Hour the world moves three times
      faster at the far end, so a fixed time window silently made the chain
      EASIER exactly where the game was supposed to be hardest.
   3. Nothing banked it. It just expired. A push-your-luck system without a
      bank is not push-your-luck; it is a decoration that fades.

   All three are fixed here. The chain multiplies SCORE, decays over road
   DISTANCE, and banks at the Gate. That produces the question the genre is
   built on and this game could not previously ask: push, or bank?

   Value is triangular — sum of (n - i) over links — so the earliest links are
   worth the most. A long chain therefore becomes more valuable and more
   fragile at the same moment, which is the whole point. */
function chainDecayM() {
  // in metres of road, so the ramp cannot retune it behind our back
  return CFG.chainDecay;
}
function bumpCombo() {
  S.combo++;
  S.chainZ = S.z;                       // the decay clock is a distance mark
  S.bestCombo = Math.max(S.bestCombo, S.combo);
  setStatMax('chain', S.combo);
  // triangular: link 1 of a 10-chain is worth 10, link 10 is worth 1
  S.chainVal += S.combo;
  // A chain starts at its second link, so a lone near miss stays quiet. From
  // there every link climbs the ladder: the sound is the escalation, so the
  // text only has to mark the milestones.
  if (S.combo >= 2) audio.link(S.combo);
  if (S.combo >= 3 && S.combo % 5 === 0) banner(S.combo + '× CHAIN', 'good');
}
/* Score multiplier from the UNBANKED chain. Capped, because an uncapped
   multiplier turns one lucky run into a leaderboard nobody else can enter. */
const comboMul = () => 1 + Math.min(CFG.chainCap, S.combo * CFG.chainStep);

/* Momentum is the OTHER multiplier, and the reason the two halves of the game
   are one game. Score accrues per metre at a rate set by how fast you are
   going, so a climb is not merely a survival cost — it is a tax on your
   multiplier, and every crest kiss is a refusal to pay it. */
const momMul = () => 1 + S.M / CFG.momScoreK;

/* Banking. The Gate is the till. */
function bankChain(why) {
  if (S.combo < 2) { S.combo = 0; S.chainVal = 0; return 0; }
  const got = Math.round(S.chainVal * comboMul() * CFG.chainUnit);
  S.banked += got;
  S.stat.banked = (S.stat.banked || 0) + got;
  bumpStat('bank');
  setStatMax('bankone', got);
  popText('BANKED  +' + got, null, 'gold');
  banner((why || 'BANKED') + '  ' + S.combo + '×', 'good');
  /* The till rings. Everything here scales with the chain, because the whole
     design is that a long chain is a bigger stake: the count-up climbs the
     same ladder the chain did, a hit-stop holds the frame for a beat (S.freeze
     is capped, and the Gate is a sealed 1.2 s anyway, so no input is lost),
     and a gold wash and sparks land the payout on the car. */
  const links = S.combo;
  audio.bank(links);
  if (links >= 3) {
    S.freeze = Math.max(S.freeze, Math.min(0.11, 0.04 + links * 0.005));
    flash('#F5C445', Math.min(0.35, 0.10 + links * 0.012));
    burstSparks(Math.min(30, 8 + links * 2));
  }
  S.combo = 0; S.chainVal = 0;
  return got;
}
/* Losing it. Distinct in character from banking, not a smaller version of it. */
function breakChain(why) {
  if (S.combo >= 3) {
    popText('CHAIN LOST  ' + S.combo + '×', null, 'dmg');
    if (fbAllow('chainbreak', 400)) { audio.deflate(S.combo); audio.thud(0.5); }
  }
  S.combo = 0; S.chainVal = 0;
}

/* ------------------------------------------------------------ faults
   The second axis. Trials' device: a quality metric held separate from a
   performance metric, so a player who cannot yet score has something to
   get better at, and a clean slow run is a legible achievement rather than
   a bad one. */
function fault(kind) {
  S.faults++;
  S.lastFaultZ = S.z;
  S.faultKind[kind] = (S.faultKind[kind] || 0) + 1;
  bumpStat('fault');
}

/* ------------------------------------------------------------ gate */
function segLabel(s) {
  if (!s) return { name: 'ROAD', sub: '' };
  if (s.type === 'flat') return { name: 'FLAT', sub: Math.round(s.len) + ' m  ·  ' + s.lanes + ' lanes' };
  const pct = Math.round((s.dy / s.len) * 100);
  if (s.type === 'descent') return { name: 'DESCENT', sub: Math.round(s.len) + ' m  ·  ' + pct + '%' };
  return { name: 'CLIMB', sub: Math.round(s.len) + ' m  ·  +' + pct + '%' };
}

function enterGate(nextSeg) {
  const laneChange = nextSeg.type === 'flat' && nextSeg.lanes !== S.lanes;
  const biomeChange = nextSeg.biome !== S.biome;
  S.mode = 'gate'; S.gateT = 0;
  S.gateTo = nextSeg.type === 'flat' ? 'flat' : 'grade';
  S.gateSeg = nextSeg; S.gatesCrossed++;
  // the breather was always a checkpoint and an ad slot; it is now also a
  // free, small pit stop, so a careful driver is never on a one-way road
  const fixed = repair(CFG.repairGate, 'PIT STOP');
  if (fixed > 0) bumpStat('fix', 0);
  bumpStat('gate');
  /* THE GATE IS THE TILL.

     This single line is what turns the chain from a decoration into the
     game's central decision. Everything you have chained since the last Gate
     is unbanked and dies with you; crossing converts it to score you cannot
     lose. So the last hundred metres before a Gate is the best moment in the
     run — push for one more crest kiss, or coast in clean and take the money.

     Momentum is stamped here too (below), so the two systems interlock rather
     than sitting side by side: arriving fast is worth more than arriving. */
  /* One glyph per gate, for the share grid. Recorded here because the Gate is
     the only place the run has a natural, comparable checkpoint. */
  S.gateLog.push(S.combo >= 8 ? '\u25C6' : S.combo >= 3 ? '\u25B2'
    : S.faults > (S.lastLogFaults || 0) ? '\u2715' : '\u00B7');
  S.lastLogFaults = S.faults;
  bankChain('GATE');
  if (S.gatesCrossed >= S.nextRestGate && nextSeg.type === 'flat') {
    S.nextRestGate = S.gatesCrossed + 5;
    S.restDue = unlocked('rest');
  }
  S.reviveZ = S.z; S.reviveM = S.M; S.reviveLanes = S.lanes;   // the gate is the checkpoint
  S.air = false; S.vy = 0; S.y = 0;
  S.jetT = 0; if (jetRig) jetRig.visible = false; hud.jet.classList.remove('show');
  const L = segLabel(nextSeg);
  hud.cardName.textContent = L.name;
  hud.cardSub.textContent = L.sub;
  hud.cardM.textContent = Math.round(S.M);
  const extra = laneChange ? 'ROAD WIDENS TO ' + nextSeg.lanes + ' LANES'
    : biomeChange ? 'ENTERING ' + BIOMES[nextSeg.biome].label : '';
  hud.cardExtra.textContent = extra;
  hud.cardExtra.style.display = extra ? '' : 'none';
  hud.card.className = 'card show ' + (nextSeg.type === 'descent' ? 'd' : nextSeg.type === 'climb' ? 'c' : 'f');
  setBiome(nextSeg.biome, false);
  audio.music.setBiome(nextSeg.biome);
  audio.tone(nextSeg.type);
}

/* ------------------------------------------------------------ update */
function update(dt) {
  if (S.paused) return;
  // the menu plays over live scenery: the car cruises, nothing can touch it,
  // and no score accrues. A still frame behind a title screen reads as a bug
  if (S.atTitle) {
    S.z += 26 * dt;
    S.x = Math.sin(S.z * 0.006) * 3.1;      // a lazy weave: the car is alive
    S.y = 0; S.vy = 0; S.air = false;
    updateCarTransform(dt);
    return;
  }
  if (S.freeze > 0) { S.freeze -= dt; return; }
  // The kiss beat. The timer runs on the real step and only the simulation is
  // slowed, so it is the same length in sim-seconds at any frame rate. Every
  // time-dependent term below uses damp(), so a smaller dt is exact, not a
  // lurch.
  if (S.kissSlowT > 0) { S.kissSlowT = Math.max(0, S.kissSlowT - dt); dt *= 0.4; }
  tutorial(dt);
  updateVerb();
  puffSmoke(dt);

  /* ---- the seizure: the ending this whole system exists to produce ----
     Not a fail state that deletes the run — the engine lets go, the car
     pours smoke, and it rolls to a stop under its own dying momentum while
     the player watches the distance they were about to beat slide past. */
  if (S.seizeT > 0) {
    S.seizeT -= dt;
    const k = clamp(S.seizeT / CFG.seizeTime, 0, 1);
    S.throttle = 0; S.brake = 0; S.redline = false;
    S.M = Math.min(S.M, CFG.momMax * 0.30 * k);   // coasting down, not braking
    S.z += speed() * dt * k;
    S.susp = Math.max(S.susp, (1 - k) * 0.2 * Math.abs(Math.sin(S.seizeT * 22)));
    updateCarTransform(dt);
    if (S.seizeT <= 0) die(S.seizeReason || 'ENGINE SEIZED');
    return;
  }

  if (S.mode === 'dead') {
    S.deadT += dt;
    S.slowmo = lerp(S.slowmo, 0.1, dt * 4);
    S.z += speed() * dt * S.slowmo;
    updateCarTransform(dt * S.slowmo);
    return;
  }

  S.immune = Math.max(0, S.immune - dt);
  if (S.springT > 0) S.springT = Math.max(0, S.springT - dt);
  if (S.mortarT > 0) S.mortarT = Math.max(0, S.mortarT - dt);
  // the chain decays over ROAD DISTANCE, so the ramp cannot soften it
  if (S.combo > 0 && S.z - S.chainZ > chainDecayM()) breakChain('faded');
  if (S.coyoteT > 0) S.coyoteT = Math.max(0, S.coyoteT - dt);
  // it was set and never counted down: the class survived until the next
  // resetRun, so one bad drink wobbled the rest of the session
  if (S.wobbleT > 0) {
    S.wobbleT = Math.max(0, S.wobbleT - dt);
    if (S.wobbleT <= 0) document.body.classList.remove('wobbly');
  }
  // fire a buffered input the moment it becomes legal, not at window end
  if (S.buffT > 0) {
    S.buffT = Math.max(0, S.buffT - dt);
    if (S.mode === 'flat' && doFlatInput(S.buff)) { S.buff = ''; S.buffT = 0; }
    else if (S.buffT <= 0) S.buff = '';
  }
  if (S.boostT > 0) {
    S.boostT -= dt;
    S.M = Math.max(S.M, Math.min(CFG.boostM * 0.82, momCap()));
    // rate-based, not chance-per-tick: a per-tick probability silently doubles
    // the particle count when the simulation rate doubles
    if (Math.random() < 48 * dt) burstDust(1, 2.2);
  }

  if (S.mode === 'gate') {
    S.gateT += dt;
    S.z += speed() * dt;
    updateCarTransform(dt);
    if (S.gateT >= CFG.gateDur) {
      S.mode = S.gateSeg.type === 'flat' ? 'flat' : 'grade';
      S.view = S.gateTo;
      S.lanes = S.gateSeg.lanes;
      S.targetLane = S.gateSeg.type === 'flat'
        ? Math.floor(S.lanes / 2) : Math.min(S.targetLane, S.lanes - 1);
      S.immune = CFG.postGateImmune;
      hud.card.classList.remove('show');
    }
    return;
  }

  const here = segAt(route, S.z);
  // the flight passes OVER segment boundaries. A gate is a ground transition,
  // and firing one mid-air yanked the player out of the sky and dropped them
  // onto a climb with no momentum — which then stalled and seized. The gates
  // crossed while aloft are simply skipped; the landing rejoins whatever the
  // road is doing.
  if (S.mode !== 'fly' && here.type === 'gate' && S.lastGateZ0 !== here.z0) {
    S.lastGateZ0 = here.z0;
    enterGate(segAt(route, here.z0 + here.len + 5));
    return;
  }
  if (S.mode === 'fly' && here.type === 'gate') S.lastGateZ0 = here.z0;

  if (S.mode === 'rest') { updateRest(dt); return; }
  if (S.mode === 'fly') { updateFly(dt); }
  else if (S.mode === 'flat') updateFlat(dt, here);
  else updateGrade(dt, here);

  if (S.mode === 'dead') return;
  updateCoins(dt);
  S.runT += dt;
  // the flight sets its own multiplier; the ground ramp must not stomp it
  if (S.mode !== 'fly') S.ramp = rampAt(S.z, rulesById(S.rules));
  recordGhostSample();
  if (S.ghost) {
    S.ghostZ = ghostZAt(S.ghost, S.runT);
    S.ghostDelta = S.z - S.ghostZ;
    S.ghostAhead = S.ghostDelta >= 0;
  }
  setStatMax('dist', Math.round(S.z));
  // 'clean' is distance you covered with the car still healthy — it freezes
  // the moment you drop below 80% and resumes if you repair back above it
  if (condK() >= 0.8) setStatMax('clean', Math.round(S.z));
  // distance since the last fault: the long-tier goal that asks for
  // precision over persistence, and the only one a careless run cannot buy
  if (S.faults === 0) setStatMax('clean1k', Math.round(S.z));
  else setStatMax('clean1k', Math.round(S.z - (S.lastFaultZ || 0)));
  if (S.z >= S.nextMilestone) {
    banner(Math.round(S.nextMilestone) + ' M', 'good');
    addM(18); audio.chime(3);
    S.nextMilestone += 500;
  }
  updateCarTransform(dt);
}

function updateFlat(dt, seg) {
  // ---- lift drone ----
  if (S.restDue && S.z - segAt(route, S.z).z0 > 120) { S.restDue = false; enterRest(); return; }

  // the launch: a marked point on a long flat that throws you into the air
  for (const L of flyContent.launches) {
    if (L.used || S.z < L.z - 2 || S.z > L.z + 10) continue;
    L.used = true;
    startFlight();
    return;
  }

  for (const f of flatContent.fixes) {
    if (f.mesh && !f.taken) {
      // a damaged car makes the toolbox pulse: the game points at the thing
      // you need at the moment you need it, and ignores you when you don't
      const want = condK() * 100 < CFG.smokeAt ? 1 : 0;
      f.mesh.rotation.y = Math.sin(S.z * 0.05) * 0.3;
      f.mesh.scale.setScalar(1 + want * Math.sin(performance.now() * 0.006) * 0.12);
    }
    if (f.taken || Math.abs(f.z - S.z) > 3.0) continue;
    if (Math.abs(S.x - f.x) > 2.4 || S.y > 2.2) continue;
    f.taken = true;
    if (f.mesh) f.mesh.visible = false;
    const got = repair(CFG.repairCrate, 'REPAIRED');
    bumpStat('fix');
    banner(got > 0 ? 'REPAIRED' : 'SPARES STOWED', 'good');
    audio.chime(5);
    flash('#4BE08A', 0.18);
    if (got === 0) { S.coins += 3; addM(10); }   // never a wasted pickup
  }

  for (const j of flatContent.jets) {
    if (j.mesh) { j.mesh.rotation.y += dt * 1.8; j.mesh.position.y = heightAt(route, j.z) + 2.4 + Math.sin(S.z * 0.1) * 0.18; }
    if (j.taken || Math.abs(j.z - S.z) > 3.0) continue;
    if (Math.abs(S.x - j.x) > 2.4) continue;
    j.taken = true;
    if (j.mesh) j.mesh.visible = false;
    S.jetT = CFG.jetTime;
    S.air = false; S.vy = 0;
    banner('LIFT DRONE', 'good');
    audio.chime(5);
    flash('#18C0CE', 0.24);
  }
  if (S.jetT > 0) {
    S.jetT -= dt;
    jetRig.visible = true;
    for (const r of jetRotors) r.rotation.y += dt * 34;
    S.y = lerp(S.y, S.jetT > 0.9 ? CFG.jetHeight : 0, damp(3.4, dt));
    if (Math.random() < 36 * dt) burstDust(1, 1.6);
    hud.jet.classList.add('show');
    hud.jetBar.style.transform = 'scaleX(' + clamp(S.jetT / CFG.jetTime, 0, 1) + ')';
    if (S.jetT <= 0) { S.jetT = 0; S.y = 0; jetRig.visible = false; hud.jet.classList.remove('show'); }
  }

  const cruise = (190 + Math.min(120, S.z * 0.022)) * CFG.speedScale * wearMul(CFG.wearTop);
  if (S.M < cruise) addM(Math.min(CFG.flatAuto * dt, cruise - S.M));
  else S.M -= (S.M - cruise) * 0.12 * dt;

  const _dz = speed() * dt;
  S.z += _dz;

  const tx = laneX(S.targetLane, S.lanes);
  S.x = lerp(S.x, tx, damp(laneRateNow(), dt));
  S.roll = lerp(S.roll, clamp((tx - S.x) * 0.10, -0.18, 0.18), damp(9, dt));
  if (Math.abs(S.x - tx) < 0.05) S.lane = S.targetLane;

  /* The fast line. How close to the centre of the nearest lane you are, as
     0..1, and only while you are actually on the road and not mid-transit.
     Squared, so the payout is concentrated at genuine precision rather than
     handed out for being vaguely in a lane. */
  if (!S.air) {
    // laneX runs the other way (lane 0 is screen LEFT, at POSITIVE x), so
    // invert rather than assuming — getting this backwards silently pays the
    // bonus for being maximally off-line, which is worse than paying nothing
    const li = clamp(Math.round((S.lanes - 1) / 2 - S.x / CFG.laneW), 0, S.lanes - 1);
    const off = Math.abs(S.x - laneX(li, S.lanes));
    const k = clamp(1 - off / CFG.lineWidth, 0, 1);
    S.line = k * k;
    if (S.line > 0.5) S.stat.line = (S.stat.line || 0) + _dz;
  } else S.line = 0;
  updateFlow(_dz);

  if (S.air) {
    S.vy -= CFG.gravity * dt;
    S.y += S.vy * dt;
    if (S.y <= 0) {
      const impact = S.vy;
      S.y = 0; S.air = false; S.vy = 0;
      S.coyoteT = CFG.coyote;
      S.susp = clamp(-impact * 0.045, 0, 0.55);
      S.shake = Math.max(S.shake, clamp(-impact * 0.02, 0, 0.5));
      burstDust(12, 2.6);
      if (impact < -13.5) {
        addM(CFG.badLand, 'HARD LANDING'); damage(CFG.dmgHard, 'HARD LANDING');
        fault('land'); breakChain();
      } else { addM(CFG.goodLand, 'CLEAN LANDING'); bumpCombo(); }
    }
  } else S.coyoteT = CFG.coyote;   // topped up while grounded; decays in the air

  for (const o of flatContent.obs) {
    const dz = o.z - S.z;
    if (dz > 150 || dz < -34) continue;

    if (o.kind === 'traffic') {
      o.z += o.vz * dt;
      o.x = laneX(o.lane, seg.lanes);
      if (o.mesh) o.mesh.position.set(o.x, heightAt(route, o.z), o.z);
    } else if (o.kind === 'roller') {
      o.z += o.vz * dt;
      o.x = laneX(o.lane, seg.lanes);
      if (o.mesh) { o.mesh.position.set(o.x, heightAt(route, o.z) + 1.55, o.z); o.mesh.rotation.x += dt * 4.5; }
    } else if (o.kind === 'drifter') {
      o.phase += dt * o.rate;
      o.x = lerp(laneX(o.from, seg.lanes), laneX(o.to, seg.lanes), (Math.sin(o.phase) + 1) / 2);
      if (o.mesh) o.mesh.position.set(o.x, heightAt(route, o.z), o.z);
    }

    // only bars and ramps are "consumed"; everything else stays solid
    if ((o.kind === 'bar' || o.kind === 'ramp') && o.hit) continue;
    if (Math.abs(o.z - S.z) >= (o.len / 2 + 2.0)) continue;

    if (o.kind === 'bar') {
      if (S.y < o.h - 0.15) { if (S.immune <= 0) { die('HIT THE BARRIER'); return; } }
      else { o.hit = true; addM(6, 'CLEARED'); bumpCombo(); bumpStat('bar'); }
      continue;
    }
    if (o.kind === 'ramp') {
      if (!S.air) { S.air = true; S.vy = CFG.jumpV * 1.05; o.hit = true; audio.whoosh(); }
      continue;
    }
    const gap = Math.abs(S.x - o.x);
    const half = o.kind === 'traffic' ? 1.3 : 1.25;
    if (gap < CFG.carHalf + half && S.y < o.h - 0.2) {
      if (S.boostT > 0) {                      // boost smashes through
        o.hit = true; o.scored = true;
        if (o.kind === 'block') {
          setInstance(blockMesh, o.inst, 0, -9999, 0, 0.0001);
          blockMesh.instanceMatrix.needsUpdate = true;
          if (blockBand) {
            setInstance(blockBand, o.inst, 0, -9999, 0, 0.0001);
            blockBand.instanceMatrix.needsUpdate = true;
          }
        }
        else if (o.mesh) o.mesh.visible = false;
        addM(14, 'SMASH'); bumpCombo();
        burstSparks(14); S.shake = Math.max(S.shake, 0.35);
        continue;
      }
      if (S.immune > 0) continue;
      // THREE bands, not two. A square hit still ends the run — that has to
      // stay absolute or nothing on the flat is frightening. But the outer
      // 0.5 m of the collision box is a CLIP: you caught the corner, and the
      // game charges you a fifth of the car and most of your momentum instead
      // of deleting the run. This is where "crashes slightly" lives, and it
      // is what makes condition a resource you manage rather than a readout.
      if (rulesById(S.rules).clips && gap > CFG.carHalf + half - 0.5 && !o.clipped) {
        o.clipped = true;
        damage(CFG.dmgClip, 'CLIPPED IT');
        addM(-70); breakChain(); fault('clip'); S.immune = 0.55;
        S.shake = Math.max(S.shake, 0.8); S.freeze = 0.055;
        S.roll += (S.x > o.x ? 1 : -1) * 0.22;
        kick(S.x > o.x ? 1 : -1, -0.3, 0.55);
        burstSparks(26); flash('#FF5A3C', 0.22);
        audio.crash();
        continue;
      }
      die(o.kind === 'roller' ? 'HIT BY A BOULDER' : o.kind === 'traffic' ? 'REAR-ENDED' : 'HIT A BLOCK');
      return;
    } else if (gap < CFG.carHalf + half + 1.15 && !o.scored) {
      o.scored = true;                       // scoring flag, NOT a collision flag
      addM(CFG.nearMiss, 'NEAR MISS'); addBoost(6);
      bumpCombo(); bumpStat('near');
      if (fbAllow('near', 190)) {
        flash('#14A2AE', 0.10);
        S.shake = Math.max(S.shake, 0.16);
        kick(S.x > o.x ? 0.4 : -0.4, 0, 0.12);
      }
    }
  }
}

/* How long it takes to cover dz from here IF NOTHING CHANGES — same momentum
   integration the grade update runs, with the pedals frozen where they are.
   A rockfall is timed against this, which is what makes "keep doing what you
   are doing" the one answer that always fails: on a descent you accelerate
   into it, on a climb you decay into it, and the boulder knows both. */
// one step of the momentum/position model the boulder timing is built on.
// It must match updateGrade's engine: the redline (throttle held >0.55 s on a
// non-climb) is x1.6, and ignoring it made a fast car arrive EARLIER than the
// boulder expected, so holding survived about half the time.
function coastStep(st, z0, thr, brk, dt) {
  const g = gradeAt(route, z0 + st.z), vRaw = st.m / CFG.speedK;
  if (thr > 0) {
    st.held += dt;
    if (st.held > 0.55 && g < 0.01) st.rl = true;
  } else { st.held = 0; st.rl = false; }
  const eng = CFG.engine * powerMul() * (g > 0.005 ? CFG.climbEngine * climbMul() : 1);
  let dM = thr * eng * (st.rl ? CFG.redlineMul : 1);
  dM -= brk * CFG.brake;
  dM -= CFG.gravK * Math.sin(Math.atan(g));
  dM -= CFG.dragK * vRaw * vRaw;
  st.m = clamp(st.m + dM * dt, CFG.momMin, CFG.momMax);
  st.z += clamp(vRaw, CFG.vMin, CFG.vMax) * (1 - CFG.brakeBite * brk) * dt;
  // boost pads are fixed and known ahead, and each one is a step in momentum;
  // a car that will take one arrives early, and the boulder has to expect that
  for (const b of gradeContent.boosts) {
    if (b.taken || st.hit.has(b) || Math.abs(b.z - (z0 + st.z)) > 3.0) continue;
    st.hit.add(b);
    st.m = clamp(st.m + CFG.boostPad, CFG.momMin, CFG.momMax);
  }
  // ...and so is a rock on the road, which costs a grounded car momentum
  for (const r of gradeContent.rocks) {
    if (r.hit || st.hit.has(r) || Math.abs(r.z - (z0 + st.z)) > 2.4) continue;
    st.hit.add(r);
    st.m = clamp(st.m + CFG.rockHit, CFG.momMin, CFG.momMax);
  }
}
function coastTime(z0, dz, M, thr, brk) {
  const st = { z: 0, m: M, held: S.throttleHeld, rl: S.redline, hit: new Set() }, dt = 1 / 60;
  let t = 0;
  while (st.z < dz && t < 4) { coastStep(st, z0, thr, brk, dt); t += dt; }
  return t;
}
function updateGrade(dt, seg) {
  const g = gradeAt(route, S.z);
  const sinT = Math.sin(Math.atan(g));

  const kThr = keys['ArrowRight'] || keys['d'] || keys[' '] || keys['ArrowUp'] || keys['w'] || pedal.right;
  const kBrk = keys['ArrowLeft'] || keys['a'] || keys['ArrowDown'] || keys['s'] || pedal.left;
  S.throttle = kThr ? 1 : 0;
  S.brake = kBrk ? 1 : 0;
  // the brake bites on the ground only; in the air the pedal rotates the car, and
  // slowing it there would shorten every jump
  S.brakeK += ((S.brake && !S.air ? 1 : 0) - S.brakeK) * damp(12, dt);

  if (S.throttle > 0) {
    S.throttleHeld += dt;
    if (S.throttleHeld > 0.55 && g < 0.01) S.redline = true;
  } else {
    if (S.throttleHeld > 0.05) S.releasedAt = S.z;
    S.throttleHeld = 0; S.redline = false;
  }

  // whoop strips shake the car and, at speed, throw micro-airs
  if (!S.air && seg.whoops) {
    S.susp = Math.max(S.susp, Math.abs(Math.sin(S.z * 0.36)) * 0.16);
    const v0 = speed();
    if (v0 > 26 && Math.cos(S.z * 0.36) < -0.94) {
      S.air = true; S.vy = 1.6 + (v0 - 26) * 0.09; S.microAir = true;
    }
  }

  const vRaw = S.M / CFG.speedK;
  // a worn engine makes less power everywhere, and much less of it uphill —
  // the climb is where the player FEELS the neglect
  const engEff = CFG.engine * powerMul() * (g > 0.005 ? CFG.climbEngine * climbMul() : 1);
  let dM = S.throttle * engEff * (S.redline ? CFG.redlineMul : 1);
  dM -= S.brake * CFG.brake;
  dM -= CFG.gravK * sinT;
  dM -= CFG.dragK * vRaw * vRaw;
  if (S.air) dM = -CFG.dragK * vRaw * vRaw * 0.4 - 14;
  addM(dM * dt);

  {
    const dz = speed() * dt;
    S.z += dz;
    // no fast line on the grades: the crest kiss and the redline ARE this
    // section's precision mechanics, and stacking a third would be noise
    S.line = 0;
    updateFlow(dz);
  }

  // A healthy car is guaranteed to crest every climb — that is what the climb
  // validator proves. A wrecked one is not, and grinding uphill at walking
  // pace forever is not a game state anyone should be left in. Two seconds of
  // genuine stall routes into the seizure, which is a real ending.
  if (g > 0.04 && S.M < 42 && !S.air) {
    S.stallT += dt;
    if (S.stallT > 2.0) seize('STALLED ON THE CLIMB');
  } else if (S.stallT > 0) {
    S.stallT = Math.max(0, S.stallT - dt * 2);
  }

  while (S.lastCrestIdx < crests.length && crests[S.lastCrestIdx] < S.z - 3) S.lastCrestIdx++;
  const cz = crests[S.lastCrestIdx];
  if (cz !== undefined && Math.abs(cz - S.z) < 2.2 && !S.air) {
    const releaseDist = speed() * CFG.crestWindow;
    if (S.throttle === 0 && (S.z - S.releasedAt) < releaseDist + 9) {
      S.kisses++; S.kissChain++;
      S.bestKissChain = Math.max(S.bestKissChain, S.kissChain);
      const before = S.M;
      S.M = clamp(S.M * CFG.crestMul, 0, momCap());
      popText('CREST KISS ×' + S.kissChain, S.M - before, 'gold');
      if (S.kissChain > 1) banner('CREST CHAIN ×' + S.kissChain, 'good');
      flash('#FFFFFF', 0.26);
      /* The beat: a 0.14 s slow-motion window and a small shake, so the frame
         where you stayed glued to the crest is one you can feel. It is only
         reachable on a success (this branch), and crests are hundreds of
         metres apart, so it cannot pile up into texture. */
      S.kissSlowT = 0.14; S.shake = Math.max(S.shake, 0.3);
      audio.kiss(S.kissChain);
      bumpCombo(); bumpStat('kiss'); addBoost(10);
    } else if (speed() > 20) {
      S.air = true; S.vy = clamp(speed() * 0.20, 2, 9); S.kissChain = 0;
    }
    S.lastCrestIdx++;
  }

  if (S.air) {
    S.vy -= CFG.gravity * dt;
    S.y += S.vy * dt;

    // Hill Climb's core skill, and the thing this mode was missing: the pedals
    // rotate the vehicle in the air. Throttle lifts the nose, brake drops it.
    // Because being airborne already costs momentum here, this is damage
    // limitation rather than a reward for flying.
    /* The pedals have LIMITED authority, and the limit is measured against
       THE SLOPE YOU ARE ABOUT TO LAND ON — not against level.

       That distinction is the whole fix. A player who holds the throttle
       across a gap (the natural thing to do, since holding it is how the speed
       was earned) must land badly, never fatally. Clamping to level made that
       true on flat ground and false on a steep descent, where level IS badly
       rotated relative to the hill: two chasms out of five became coin flips
       that the landing rule decided, with no input that could have changed it.

       Clamped this way, |pitch - slope| can never exceed airAuth from the
       pedals alone, so the pedals can always reach a survivable attitude on
       any terrain. What still kills you is rotation the TERRAIN gave you at
       launch and you failed to cancel — which is the skill this was always
       meant to test. */
    const slopeAim = Math.atan(gradeAt(route, S.z + speed() * 0.28));
    const hi = slopeAim + CFG.airAuth, lo = slopeAim - CFG.airAuth;
    let torque = (S.throttle - S.brake) * CFG.airTorque;
    if ((S.pitch > hi && torque > 0) || (S.pitch < lo && torque < 0)) torque = 0;
    S.pitchVel += torque * dt;
    S.pitchVel -= S.pitchVel * CFG.airDamp * dt;
    // A torque cut alone is not a limit. Angular velocity already in the car
    // keeps rotating it past the clamp for another half second — which is
    // enough to turn a survivable landing into a fatal one, and it is why one
    // chasm in five stayed a coin flip after the clamp was added. Past the
    // limit, kill the velocity that is still carrying you outward.
    if ((S.pitch > hi && S.pitchVel > 0) || (S.pitch < lo && S.pitchVel < 0)) S.pitchVel = 0;
    // do-nothing assist: a passive player drifts level and survives, badly
    if (!S.throttle && !S.brake) S.pitch = lerp(S.pitch, 0, damp(0.9, dt));
    S.pitch = clamp(S.pitch + S.pitchVel * dt, -1.5, 1.5);
    S.landDiff = S.pitch - Math.atan(gradeAt(route, S.z + speed() * 0.25));

    if (S.y <= 0) {
      const impact = S.vy;
      const slope = Math.atan(gradeAt(route, S.z));
      /* LANDING GRACE.

         A binary verdict struck at the exact instant of contact reads as
         "the game is broken", not "I was bad" — the commonest version of it
         is a player who was rotating the right way and simply ran out of
         frames. So a landing is judged on where the car was GOING, not only
         on where it was: if the pedals were still closing the angle at
         touchdown, credit up to landSnap of the rotation still in flight.

         This does not soften the skill. Landing angle remains the core of the
         hill game and the window is unchanged for anyone who was not already
         correcting. It removes only the losses that felt arbitrary. */
      const closing = (S.pitch - slope) * S.pitchVel < 0;
      const diff = Math.max(0, Math.abs(S.pitch - slope) - (closing ? CFG.landSnap : 0));
      S.y = 0; S.air = false; S.vy = 0; S.pitchVel = 0;
      // micro-airs from whoops are texture: a wobble, never a verdict
      if (S.microAir && impact > -7) {
        S.microAir = false;
        S.susp = Math.max(S.susp, 0.2);
        burstDust(3, 1.6);
        if (diff > CFG.landRough) {
          addM(-10); damage(CFG.dmgWhoop, 'BOTTOMED OUT');
          S.shake = Math.max(S.shake, 0.3);
        }
        S.kissChain = 0;
        return;
      }
      S.microAir = false;
      S.susp = clamp(-impact * 0.05, 0, 0.6);
      S.shake = Math.max(S.shake, clamp(-impact * 0.022, 0, 0.6));
      burstDust(16, 3.4);
      S.kissChain = 0;
      if (diff >= CFG.landRough) {
        die(Math.abs(S.pitch) > 1.1 ? 'LANDED ON YOUR ROOF' : 'LANDED SIDEWAYS');
        return;
      }
      if (diff <= CFG.landClean) {
        addM(22, 'PERFECT LANDING');
        bumpCombo(); bumpStat('land');
        flash('#2FD3E2', 0.14);
      } else {
        addM(-34, 'ROUGH LANDING');
        damage(CFG.dmgRough, 'HARD LANDING');
        S.shake = Math.max(S.shake, 0.55);
        breakChain(); fault('land');
      }
    }
  } else {
    S.pitchVel = 0;
  }

  for (const r of gradeContent.ramps) {
    if (!r.used && (!S.air || S.y < HOP_CATCH_H) && Math.abs(r.z - S.z) < 3.0) {
      r.used = true;                          // one launch per pass: a low, just-launched car must not re-trigger
      S.air = true;
      S.microAir = false;
      S.vy = CFG.jumpV * 0.72 + r.h * 2.6 + Math.max(0, -g) * 9;
      S.pitchVel = 0.5;                       // ramps kick the nose up
      audio.whoosh();
      break;
    }
  }
  for (const c of gradeContent.chasms) {
    /* The kicker used to need `!S.air`. An unkissed crest launches the car
       (clamp(speed * 0.2, 2, 9) upward, above), and green's 721 m chasm has
       its kicker only 11 m past a crest. A fast car's hop is longer than that,
       so it was still in the air over the 6 m kicker window, skipped the
       launch and dropped into the gap: entry momentum 440+ on green, 500 on
       drop. That made a Crest Kiss (x1.35 momentum) the thing that killed you,
       and the validator never saw it because it proves the launch clears the
       gap, not that the launch happens. (First diagnosis blamed whoop micro-
       hops; the trace showed microAir false throughout. It is the crest hop.)
       A hop close to the road is caught by the kicker; a high jump is not. */
    const hopping = S.air && S.y < HOP_CATCH_H;
    if ((!S.air || hopping) && Math.abs(kickerZ(c) - S.z) < 3.0) {
      S.air = true;
      S.microAir = false;          // it is a real jump now, and lands like one
      S.vy = kickerVy(g);          // same function the validator uses
      bumpStat('gap');
      audio.whoosh();
      break;
    }
  }
  if (inChasm(S.z) && !S.air && S.y <= 0.2 && S.immune <= 0) { die('FELL INTO THE GAP'); return; }

  // ---- FALLERS: the timed-threat beat this mode was missing ----
  for (const f of gradeContent.fallers) {
    const dz = f.z - S.z;
    if (f.state === 'idle') {
      // arm when the player is ~2.2 s out at current speed: holding your
      // current speed puts you exactly under it, so you MUST act
      if (dz > 0 && dz < speed() * CFG.fallLead) {
        f.state = 'warn'; f.t = 0;
        // the boulder's fall is timed to the player's ARRIVAL, not to a fixed
        // clock: hold this speed and it lands on your roof. Brake and it lands
        // in front of you; floor it and you are already past. Doing nothing is
        // the one answer that cannot work — that is the whole hazard.
        f.dur = clamp(coastTime(S.z, dz, S.M, S.throttle, S.brake), 0.85, 2.8);
        f.shadow.visible = true;
        f.mesh.visible = true;
        f.mesh.position.set(0, heightAt(route, f.z) + 34, f.z);
        audio.whistle(f.dur);
        if (!save.tut.fall) showTut('ROCKFALL — BRAKE (or BOOST) to miss it', 'fall', 3.2);
      }
    } else if (f.state === 'warn') {
      f.t += dt;
      const k = clamp(f.t / f.dur, 0, 1);
      f.shadow.material.opacity = 0.16 + k * 0.4;
      f.shadow.scale.setScalar(1.35 - k * 0.35);
      f.mesh.position.y = heightAt(route, f.z) + 34 * (1 - k * k);
      f.mesh.rotation.x += dt * 3;
      if (f.t >= f.dur) {
        f.state = 'done';
        f.shadow.visible = false; f.mesh.visible = false;
        S.shake = Math.max(S.shake, 0.85);
        audio.thud();
        for (let i = 0; i < 18; i++) {
          dust.emit((Math.random() - 0.5) * 7, heightAt(route, f.z) + 0.4, f.z + (Math.random() - 0.5) * 4,
            (Math.random() - 0.5) * 12, 2 + Math.random() * 7, (Math.random() - 0.5) * 12, 0.55);
        }
        if (Math.abs(dz) < f.r + 2.2 && S.immune <= 0 && S.boostT <= 0) {
          die('CRUSHED BY A ROCKFALL');
          return;
        }
        if (Math.abs(dz) < f.r + 6) { addM(9, 'CLOSE ONE'); bumpCombo(); addBoost(7); }
      }
    }
  }

  // ---- OVERHANGS: you must be on the ground ----
  for (const a of gradeContent.arches) {
    if (Math.abs(a.z - S.z) > 2.2) continue;
    if (S.y > a.gap - 1.15) {
      if (S.immune <= 0) { die('HIT THE OVERHANG'); return; }
    } else if (!a.scored) {
      a.scored = true;
      if (S.air) { addM(12, 'THREADED IT'); bumpCombo(); addBoost(8); }
    }
  }

  // ---- SPEED WALLS: momentum is the key, and the wall shows the lock ----
  for (const w of gradeContent.walls) {
    const dz = w.z - S.z;
    if (w.gauge && dz > -6 && dz < 90) {
      const enough = S.M >= w.need || S.boostT > 0;
      w.gauge.color.setHex(enough ? 0x4BE08A : 0xFF5A3C);
      w.gauge.emissive.setHex(enough ? 0x4BE08A : 0xFF5A3C);
      w.gauge.emissiveIntensity = 2.0 + Math.sin(performance.now() * 0.006) * 0.8;
      if (dz > 0 && dz < 60 && !w.warned) {
        w.warned = true;
        if (!save.tut.wall) showTut('SPEED WALL — green means you have the momentum', 'wall', 3.0);
      }
    }
    if (w.broken || Math.abs(dz) > 2.0) continue;
    if (S.M >= w.need || S.boostT > 0) {
      w.broken = true;
      if (w.mesh) w.mesh.visible = false;
      addM(26, 'SMASHED THROUGH');
      // going through a wall is a reward AND a bill: the barrier does not
      // move out of the way politely
      damage(CFG.dmgWall, 'PANEL DAMAGE');
      bumpCombo(); bumpStat('wall'); addBoost(9);
      burstSparks(22); S.shake = Math.max(S.shake, 0.6); S.freeze = 0.045;
      kick(0, -1, 0.4);
      flash('#4BE08A', 0.2);
      audio.crash();
    } else if (S.immune <= 0) {
      die('NOT ENOUGH SPEED FOR THE WALL');
      return;
    }
  }

  for (const r of gradeContent.rocks) {
    if (r.hit || Math.abs(r.z - S.z) > 2.4) continue;
    if (S.y > r.r * 1.4) continue;
    r.hit = true;
    if (r.mesh) r.mesh.visible = false;
    addM(CFG.rockHit, 'ROCK');
    damage(CFG.dmgRock, 'ROCK');
    S.susp = 0.55; S.shake = 0.75; S.freeze = 0.05; breakChain(); fault('hit');
    kick(r.off > 0 ? -1 : 1, -0.5, 0.42);
    burstSparks(18); audio.thud();
  }

  for (const b of gradeContent.boosts) {
    if (b.taken || Math.abs(b.z - S.z) > 3.0) continue;
    b.taken = true;
    if (b.mesh) b.mesh.visible = false;
    addM(CFG.boostPad, 'BOOST');
    bumpCombo(); bumpStat('boost'); flash('#18C0CE', 0.20); audio.chime(2);
  }

  let chasing = false;
  for (const c of gradeContent.chasers) {
    if (c.seg !== seg) {
      if (c.active) { c.active = false; if (c.mesh) c.mesh.visible = false; }
      continue;
    }
    chasing = true;
    if (!c.active) { c.active = true; c.z = S.z - 30; if (c.mesh) c.mesh.visible = true; banner('BOULDER!', 'bad'); }
    c.z += Math.max(21, speed() * 0.94) * dt;
    if (c.mesh) {
      c.mesh.position.set(0, heightAt(route, c.z) + 4.2, c.z);
      c.mesh.rotation.x += dt * 2.2;
      if (Math.random() < 30 * dt) dust.emit((Math.random() - 0.5) * 6,
        heightAt(route, c.z) + 0.4, c.z - 2, (Math.random() - 0.5) * 5, Math.random() * 4, -3, 0.5);
    }
    const d = S.z - c.z;
    hud.chase.style.opacity = clamp((26 - d) / 20, 0, 1).toFixed(2);
    if (d < 3.6 && S.immune <= 0) { die('CAUGHT BY THE BOULDER'); return; }
  }
  S.chasing = chasing;
  if (!chasing) hud.chase.style.opacity = '0';

  if (g > 0.045 && S.M < 30) { die('STALLED ON THE CLIMB'); return; }

  if (!S.air && speed() > 8 && Math.random() < (S.redline ? 0.9 : 0.45)) burstDust(1, 1.2);
}

let coinSpin = 0;
function updateCoins(dt) {
  if (S.magnetT > 0) S.magnetT = Math.max(0, S.magnetT - dt);
  const list = flatContent.coins;
  let changed = false;
  coinSpin += dt * 2.6;
  const carY = heightAt(route, S.z) + S.y + 1;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.taken) continue;
    const dz = c.z - S.z;
    if (dz < -1.5) {
      if (!c.gone) { c.gone = true; setInstance(coinMesh, i, 0, -9999, 0, 0.0001); changed = true; }
      continue;
    }
    if (dz > 150) continue;
    // the magnet does not teleport coins — it DRAGS them, visibly, so the
    // player can see the thing they paid for doing its job
    if (S.magnetT > 0 && dz < 26 && dz > -2) {
      const pull = damp(3.4, dt) * clamp((26 - dz) / 20, 0.15, 1);
      c.x = lerp(c.x, S.x, pull);
      c.wy = lerp(c.wy, carY + 0.7, pull * 0.8);
    }
    if (dz > 4) {
      setInstance(coinMesh, i, c.x, c.wy + Math.sin(coinSpin + c.z * 0.2) * 0.12, c.z, 1, coinSpin + c.z * 0.1);
      changed = true;
      continue;
    }
    if (c.sky && S.jetT <= 0 && S.magnetT <= 0) continue;
    const grab = S.magnetT > 0 ? CFG.coinMagnet * 2.6 : CFG.coinMagnet;
    if (Math.abs(dz) < 2.4 && Math.abs(c.x - S.x) < grab && Math.abs(c.wy - carY) < (S.magnetT > 0 ? 5 : 2.8)) {
      c.taken = true; changed = true;
      setInstance(coinMesh, i, 0, -9999, 0, 0.0001);
      S.coins++; addM(2); bumpStat('coins'); addBoost(2.2);
      for (let k = 0; k < 3; k++) {
        coinBurst.emit(c.x, c.wy, c.z, (Math.random() - 0.5) * 7, 4 + Math.random() * 5,
          (Math.random() - 0.5) * 7, 0.45);
      }
      if (S.coins % 10 === 0) audio.coin(S.coins / 10);
    }
  }
  if (changed) coinMesh.instanceMatrix.needsUpdate = true;
}

/* Smoke is the honest readout: you can see how sick the car is from the
   chase camera without reading a single number, and it gets worse in a way
   that is visible before it is fatal. */
function puffSmoke(dt) {
  if (S.mode === 'dead') return;
  const sick = S.seizeT > 0 ? 1
    : condK() * 100 >= CFG.smokeAt ? 0
    : (CFG.smokeAt - condK() * 100) / CFG.smokeAt;
  if (sick <= 0) return;
  S.smokeT -= dt;
  if (S.smokeT > 0) return;
  S.smokeT = lerp(0.13, 0.03, sick);             // sicker = more often
  const p = carGroup.position;
  const spread = 0.4 + sick * 0.5;
  for (let i = 0; i < (S.seizeT > 0 ? 2 : 1); i++) {
    smoke.emit(
      p.x + (Math.random() - 0.5) * spread,
      p.y + 0.85 + Math.random() * 0.25,
      p.z - 2.15 + (Math.random() - 0.5) * 0.4,
      (Math.random() - 0.5) * 1.1,
      1.1 + Math.random() * 1.4 + sick * 1.4,
      -0.5 - Math.random() * 1.6,
      // short enough that it thins out well before it reaches the camera
      0.42 + sick * 0.5);
  }
}

function burstDust(n, spread) {
  const y = heightAt(route, S.z) + S.y;
  for (let i = 0; i < n; i++) {
    dust.emit(S.x + (Math.random() - 0.5) * 2.6, y + 0.25, S.z - 1.8,
      (Math.random() - 0.5) * spread, Math.random() * spread * 0.9, -2 - Math.random() * 4,
      0.4 + Math.random() * 0.4);
  }
}
function burstSparks(n) {
  const y = heightAt(route, S.z) + S.y + 0.6;
  for (let i = 0; i < n; i++) {
    sparks.emit(S.x, y, S.z + 1.2, (Math.random() - 0.5) * 11,
      3 + Math.random() * 8, 2 + Math.random() * 7, 0.35);
  }
}

/* Persist a finished run: score, bests, coins, streak, unlock progress.
   Extracted from die() so leaving a run by the pause menu's MENU button counts
   too. It used to throw the run away: coins collected and mission progress
   were only written on a crash, so quitting politely was strictly worse than
   crashing on purpose. */
function commitRun() {
  S.score = runScore();
  commitGhost();
  endDaily();
  const streakMsg = bumpStreak();
  const isBest = S.score > save.bestScore;
  save.best = Math.max(save.best, S.z);
  save.bestScore = Math.max(save.bestScore, S.score);
  // per-ruleset bests: a Rush Hour distance and a Survival one measure
  // different things and must never share a number
  const bb = save.bestBy[S.rules] || (save.bestBy[S.rules] = { dist: 0, score: 0 });
  bb.dist = Math.max(bb.dist, Math.round(S.z));
  bb.score = Math.max(bb.score, S.score);
  // pickups PLUS a slice of the score. Without the second term a cautious
  // player who drives well but takes the safe lane earns almost nothing, and
  // the economy stops rewarding the thing the game is actually about.
  const earned = S.coins + Math.floor(S.score / 90);
  save.coins += earned;
  S.earned = earned;
  save.runs += 1;
  recordRun(S.z);
  recordScore(S.score);
  announceUnlocks();
  save.bestCombo = Math.max(save.bestCombo, S.bestCombo);
  save.bestKiss = Math.max(save.bestKiss, S.bestKissChain);
  save.inflight = null;
  writeSave();
  if (cloud) cloud.schedulePush();
  return { isBest, streakMsg };
}

/* MENU from the pause screen. A run shorter than 60 m is not a run (it would
   inflate the run counter that gates unlocks); anything longer is committed
   exactly like a crash, minus the crash. */
function quitRun() {
  if (S.atTitle || S.mode === 'dead' || S.z < 60) return null;
  S.mode = 'dead'; S.deadReason = 'QUIT';
  commitRun();
  return S.earned;
}

/* Insurance against the process being killed while backgrounded: the coins
   collected so far are written aside, and paid out on the next launch if the
   run never finished. Cleared on return, on quit and on death. */
function checkpointRun() {
  if (S.atTitle || S.mode === 'dead' || S.coins <= 0) return;
  save.inflight = { coins: S.coins };
  writeSave();
}
function clearCheckpoint() {
  if (save.inflight) { save.inflight = null; writeSave(); }
}
function recoverCheckpoint() {
  const c = save.inflight && save.inflight.coins;
  save.inflight = null;
  if (typeof c === 'number' && c > 0) {
    save.coins += Math.min(c, 5000);
    writeSave();
    return Math.min(c, 5000);
  }
  return 0;
}

function die(reason) {
  if (S.mode === 'dead') return;
  S.mode = 'dead'; S.deadT = 0; S.deadReason = reason;
  verbFailed(reason); verb.cur = null; if (hud.verb) hud.verb.classList.remove('show');
  S.freeze = 0.09; S.shake = 1.0;
  kick(0, 1, 0.8);
  flash('#C2412A', 0.4);
  burstSparks(30);
  audio.crash();
  if (audio.engine) audio.engine.mute(true);
  audio.music.stop();

  const { isBest, streakMsg } = commitRun();
  maybeAskReview(isBest);

  hud.deadReason.textContent = reason;
  hud.deadScore.textContent = S.score.toLocaleString();
  hud.deadBest.textContent = isBest ? 'NEW BEST SCORE' : 'BEST ' + save.bestScore.toLocaleString();
  hud.deadBest.className = 'deadBest' + (isBest ? ' new' : '');
  /* THE RUN SUMMARY, rewritten.

     The old screen was a seven-item dashboard. That is the exact shape a
     controlled A/B (n=3,450) measured as REDUCING voluntary play by about 15%
     when it was added around a failure state. Progress UI is not free, and a
     failure screen is the worst place in the game to spend it.

     Three things replace it, and no more:

     1. What you earned - a number that visibly went up.
     2. ONE sentence naming what the run cost you. Attribution is the whole
        difference between engagement ("I know what I did wrong, go again")
        and compulsion ("I nearly had it"). Note what is deliberately absent:
        there is no "SO CLOSE" beat. The near-miss framing that mobile design
        folklore recommends here has a direct null result against it - a
        counterbalanced experiment found no effect at all on urge to continue,
        and significantly MORE frustration than a narrow win.
     3. One goal, already partly filled.

     RETRY is the largest thing on the screen and costs under a second. */
  hud.deadStats.innerHTML =
    '<span><b>' + Math.round(S.z) + '</b> m</span>' +
    '<span><b>' + Math.round(S.banked).toLocaleString() + '</b> banked</span>' +
    '<span><b>' + S.earned + '</b> \u25C6 earned</span>' +
    (unlocked('faults')
      ? '<span class="' + (S.faults === 0 ? 'good' : S.faults > 4 ? 'bad' : '') + '"><b>'
        + (S.faults === 0 ? 'CLEAN' : S.faults) + '</b>'
        + (S.faults === 0 ? ' run' : ' faults') + '</span>'
      : '');
  hud.deadNext.textContent = runVerdict();

  const rev = canRevive();
  hud.reviveBtn.style.display = rev ? '' : 'none';
  hud.deadGo.textContent = rev ? 'CONTINUE, or tap anywhere to start over' : 'TAP ANYWHERE TO RETRY';
  if (streakMsg) setTimeout(() => { if (S.mode === 'dead') banner(streakMsg, 'good'); }, 900);
  hud.reviveBtn.innerHTML = save.freeRevive > 0
    ? 'CONTINUE <span class="free">FREE</span>'
    : 'CONTINUE <span class="cost">75 coins</span>';
  // one unlock card, shown after the score has landed so it reads as a
  // reward for the run rather than as a menu that appeared
  if (pendingUnlock && hud.unlock) {
    const u = pendingUnlock; pendingUnlock = null;
    hud.unlockTitle.textContent = u.title;
    hud.unlockBody.textContent = u.body;
    setTimeout(() => { if (S.mode === 'dead') hud.unlock.classList.add('show'); }, 1100);
    audio.chime(6);
  } else if (hud.unlock) hud.unlock.classList.remove('show');
  if (hud.shareBtn) hud.shareBtn.style.display = S.daily ? '' : 'none';
  /* These fire after a delay, and retry is legal from 0.9 s (the crash lock),
     so a fast tap can start run two before they land. Unguarded, the game-over
     card popped over a live run at 430 ms and the unlock card at 1.1 s. Found
     when the boost-press check failed only inside the full suite: a previous
     check's crash had scheduled the overlay and a reset ran before it fired. */
  setTimeout(() => { if (S.mode === 'dead') hud.dead.classList.add('show'); }, 430);
  paintMeta(); paintMissions();
}

/* ------------------------------------------------------------ tutorial
   Research is blunt about this: reach core gameplay inside 60 s and cap the
   first-run tour at two steps. So there is no tutorial screen — two in-world
   prompts that never block input, plus one-shot contextual hints. */
function showTut(text, key, hold) {
  hud.tutText.textContent = text;
  hud.tut.classList.add('show');
  S.tutT = hold || 6;
  S.tutKey = key;
}
function clearTut() {
  hud.tut.classList.remove('show');
  if (S.tutKey) { save.tut[S.tutKey] = 1; writeSave(); S.tutKey = null; }
  S.tutT = 0;
}

/* ---------------------------------------------------------------- VERB STRIP
   One verb at a time, for the most urgent hazard ahead, on the grades only.
   Icon plus one word. The verbs come from measurement (tools/measure-hazards.mjs):
   a rockfall is missed by BRAKING within ~0.6 s of its warning (or by boosting);
   easing off the throttle barely helps. A crest is kissed by RELEASING.
   Colour follows the palette: amber = lethal, teal = helps you.
   Verbs fade by exposure (shown for the first VERB_FADE_AFTER encounters of each
   kind) and return for a kind after you die to it. Counts live in their own
   localStorage key, deliberately outside the synced save. */
const VERB_FADE_AFTER = 3;    // encounters per hazard kind before the verb stops showing
const VERB_CREST_LEAD = 36;   // metres before a crest
const VERB_GAP_LEAD = 70;     // metres before a chasm's kicker
const VERBS = {
  fall:  { word: 'BRAKE',   tone: 'lethal', icon: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>' },
  gap:   { word: 'LAUNCH',  tone: 'lethal', icon: '<path d="M6 18 L18 6 M9 6 H18 V15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' },
  crest: { word: 'RELEASE', tone: 'help',   icon: '<path d="M5 15 L12 8 L19 15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' },
};
const verb = { counts: { fall: 0, gap: 0, crest: 0 }, seen: new Set(), cur: null, loaded: false };
function verbLoad() {
  if (verb.loaded) return;
  verb.loaded = true;
  try {
    const v = JSON.parse(localStorage.getItem('hd_verbs') || '{}');
    for (const k of Object.keys(verb.counts)) if (Number.isFinite(v[k])) verb.counts[k] = v[k];
  } catch (e) { /* storage can be unavailable; the strip then just uses this session's counts */ }
}
function verbSave() { try { localStorage.setItem('hd_verbs', JSON.stringify(verb.counts)); } catch (e) { /* best effort */ } }
function verbFailed(reason) {
  verbLoad();
  const kind = /ROCKFALL/.test(reason) ? 'fall' : /GAP/.test(reason) ? 'gap' : null;
  if (kind && verb.counts[kind] !== 0) { verb.counts[kind] = 0; verbSave(); }
}
// which hazard is asking for a response right now: { kind, key } or null
function verbWanted() {
  if (S.mode !== 'grade' || S.seizeT > 0) return null;
  for (const f of gradeContent.fallers) {
    if (f.state === 'warn' && f.z - S.z > -2) return { kind: 'fall', key: 'fall:' + Math.round(f.z) };
  }
  let best = null, bestD = 1e9;
  for (const c of gradeContent.chasms) {
    const d = kickerZ(c) - S.z;
    if (d > -3 && d < VERB_GAP_LEAD && d < bestD) { best = { kind: 'gap', key: 'gap:' + Math.round(c.z) }; bestD = d; }
  }
  for (const cz of crests) {
    const d = cz - S.z;
    // once the throttle is already off the player has done it: nothing left to say
    if (d > 3 && d < VERB_CREST_LEAD && S.throttle > 0 && d < bestD) { best = { kind: 'crest', key: 'crest:' + Math.round(cz) }; bestD = d; }
  }
  return best;
}
function updateVerb() {
  if (!hud.verb) return;
  verbLoad();
  const w = verbWanted();
  let show = null;
  if (w) {
    // a kind that has been seen enough times fades out; an instance already
    // counted keeps showing until it passes, so it never flickers off mid-approach
    if (verb.seen.has(w.key)) show = w.kind;
    else if (verb.counts[w.kind] < VERB_FADE_AFTER) {
      verb.seen.add(w.key); verb.counts[w.kind]++; verbSave(); show = w.kind;
    }
  }
  if (show === verb.cur) return;
  verb.cur = show;
  if (!show) { hud.verb.classList.remove('show'); return; }
  const v = VERBS[show];
  hud.verb.className = 'show ' + v.tone;
  hud.verbIcon.innerHTML = v.icon;
  hud.verbWord.textContent = v.word;
}

function tutorial(dt) {
  if (S.tutT > 0) {
    S.tutT -= dt;
    // dismiss as soon as the skill is demonstrated
    if (S.tutKey === 'throttle' && S.throttle > 0) { clearTut(); return; }
    if (S.tutKey === 'crest' && S.kisses > 0) { clearTut(); return; }
    if (S.tutT <= 0) clearTut();
    return;
  }
  if (S.mode === 'flat' && !save.tut.move && S.z > 30) {
    showTut('SWIPE  ←  →   to change lane        SWIPE ↑  to jump', 'move', 8);
  } else if (S.mode === 'grade' && !save.tut.throttle) {
    showTut('HOLD the RIGHT half for THROTTLE  ·  LEFT half to BRAKE', 'throttle', 6);
  } else if (S.mode === 'grade' && save.tut.throttle && !save.tut.crest) {
    for (const mk of gradeContent.markers) {
      if (mk.z - S.z > 4 && mk.z - S.z < 40) {
        showTut('WHITE MARKS = crest ahead. RELEASE throttle to stay glued.', 'crest', 5);
        break;
      }
    }
  } else if (S.mode === 'grade' && !save.tut.arch) {
    // rockfalls and walls teach themselves at the moment they arm; the arch
    // has no telegraph of its own, so it gets one sentence, once, while the
    // thing is still far enough ahead to act on
    for (const a of gradeContent.arches) {
      if (a.z - S.z > 26 && a.z - S.z < 110) {
        showTut('LOW ARCH — you must be ON THE GROUND to fit. Brake off the bumps.', 'arch', 4.5);
        break;
      }
    }
  }
}

/* ------------------------------------------------------------ revive
   The gate is already a clean checkpoint, so reviving replays it — the
   player gets the beat back, not a teleport into a physics state they
   did not create. */
function canRevive() {
  return S.revived < 1 && S.reviveZ > 30 && (save.freeRevive > 0 || save.coins >= 75);
}
function doRevive() {
  if (!canRevive()) return;
  if (save.freeRevive > 0) save.freeRevive -= 1; else save.coins -= 75;
  writeSave();
  S.revived += 1;
  S.mode = 'flat'; S.view = 'flat';
  S.z = Math.max(20, S.reviveZ - 3);
  S.M = Math.max(200, S.reviveM);
  S.lanes = S.reviveLanes;
  S.targetLane = Math.floor(S.lanes / 2);
  S.x = laneX(S.targetLane, S.lanes);
  S.y = 0; S.vy = 0; S.air = false; S.susp = 0; S.suspV = 0;
  S.deadT = 0; S.deadReason = ''; S.slowmo = 1; S.freeze = 0; S.kissSlowT = 0;
  S.immune = 2.0; S.shake = 0; S.combo = 0; S.chainVal = 0;
  S.lastGateZ0 = -1;                       // the gate replays as the re-entry
  S.lastCrestIdx = 0;
  while (S.lastCrestIdx < crests.length && crests[S.lastCrestIdx] < S.z) S.lastCrestIdx++;
  for (const o of flatContent.obs) if (Math.abs(o.z - S.z) < 90) o.hit = true;
  for (const c of gradeContent.chasers) { c.active = false; if (c.mesh) c.mesh.visible = false; }
  hud.dead.classList.remove('show');
  hud.chase.style.opacity = '0';
  banner('BACK IN', 'good');
  audio.chime(4);
  paintMeta(); paintHud();
}

/* ============================================================ THE GHOST
   Your own best run on this route, stored as distance sampled every quarter
   second. At any moment we can ask "where was my best self at this point in
   the run?" and show the gap.

   This is the cheapest mastery feedback that exists. A score at the end tells
   you whether you did better; a live delta tells you WHERE, which is the
   thing that actually teaches. It costs one number per 250 ms — a 4 km run is
   about 600 floats — and it needs no server, no account and no opponent.

   The ghost is deliberately your PAST SELF by default. A stranger's ghost can
   be demoralising; your own is always exactly at the edge of your ability,
   because it WAS your ability. */
const GHOST_STEP = 0.25;

function ghostFor(routeId) {
  const g = save.ghosts && save.ghosts[routeId];
  return Array.isArray(g) && g.length > 4 ? g : null;
}
function ghostZAt(g, t) {
  if (!g) return 0;
  const f = t / GHOST_STEP;
  const i = Math.floor(f);
  if (i >= g.length - 1) return g[g.length - 1];
  return lerp(g[i], g[i + 1], f - i);
}
function recordGhostSample() {
  const g = S.ghostRec;
  if (!g) return;
  const want = Math.floor(S.runT / GHOST_STEP);
  while (g.length <= want && g.length < 4000) g.push(S.z);
}
// only keep it if it is genuinely a better run — otherwise the ghost drifts
// slower every time you die early, which would make it useless as a target
function commitGhost() {
  if (S.daily) return;                       // the daily has its own leaderboard
  const cur = ghostFor(save.route);
  const best = cur ? cur[cur.length - 1] : 0;
  if (S.ghostRec && S.z > best) {
    save.ghosts[save.route] = S.ghostRec.slice(0, 4000);
  }
}

/* ---- daily run control ---- */
function dailyState() {
  const plan = dailyPlan();
  const rec = save.daily && save.daily.key === plan.key ? save.daily : null;
  return { plan, played: !!(rec && rec.played), score: rec ? rec.score : 0, dist: rec ? rec.dist : 0 };
}
function startDaily() {
  const st = dailyState();
  if (st.played) { banner('DAILY ALREADY RUN', 'bad'); return false; }
  if (save.route !== st.plan.route) { save.route = st.plan.route; writeSave(); rebuildRoute(); }
  S.daily = st.plan;                          // set AFTER the rebuild, before the reset,
  resetRun();                                 // so resetRun knows to skip the ghost
  applyVehicle(st.plan.vehicle);              // the daily dictates the car
  CFG.dailyNoBoost = false;
  st.plan.mod.apply();
  showTitle(false);
  banner(st.plan.mod.name, 'good');
  setTimeout(() => banner('ONE ATTEMPT', 'bad'), 1200);
  return true;
}
function endDaily() {
  if (!S.daily) return;
  const prev = save.daily && save.daily.key === S.daily.key ? save.daily : null;
  save.daily = { key: S.daily.key, played: true,
    score: Math.max(prev ? prev.score : 0, S.score),
    dist: Math.max(prev ? prev.dist : 0, Math.round(S.z)) };
  CFG.dailyNoBoost = false;
  writeSave();
}

/* ------------------------------------------------------------ streak
   Duolingo's data: streaks roughly double daily retention, and the single
   thing that keeps them from being a punishment is the STREAK FREEZE —
   applied silently, without asking, so a missed day costs a token rather
   than the habit. We start everyone with two and hand out one a week. */
function bumpStreak() {
  const today = dayKey();
  const st = save.streak;
  if (st.last === today) return null;
  const yest = dayKey(new Date(Date.now() - 864e5));
  let msg = null;
  if (st.last === yest || !st.last) {
    st.n = (st.n || 0) + 1;
    msg = st.n > 1 ? st.n + ' DAY STREAK' : null;
  } else if (st.freezes > 0) {
    // silently spend a freeze rather than telling the player off
    st.freezes--;
    st.n = (st.n || 0) + 1;
    msg = 'STREAK SAVED';
  } else {
    st.n = 1;
  }
  st.last = today;
  st.best = Math.max(st.best || 0, st.n);
  if (st.n % 7 === 0) st.freezes = Math.min(5, st.freezes + 1);
  writeSave();
  return msg;
}

/* ------------------------------------------------------------ title
   The menu is not a separate screen — it is the running world with the run
   switched off. PLAY drops you straight into a reset, so the first thing a
   new player sees is already the game. */
function showTitle(on) {
  S.atTitle = !!on;
  document.body.classList.toggle('attract', S.atTitle);
  if (!hud.title) return;
  hud.title.classList.toggle('show', S.atTitle);
  if (!on) return;
  hud.pause.classList.remove('show');
  hud.dead.classList.remove('show');
  S.paused = false;
  hud.tBest.textContent = Math.round(save.best) + ' m';
  hud.tScore.textContent = Math.round(save.bestScore).toLocaleString();
  hud.tCoins.textContent = String(save.coins);
  const r = ROUTES.find((x) => x.id === save.route) || ROUTES[0];
  hud.tRoute.textContent = r.name;
  paintToggles();
  paintDaily();
  paintModes();
}

/* ------------------------------------------------------------ settings
   Three switches, mirrored on the title and in pause, both painted from the
   same save flags so they can never disagree. */
/* Progressive disclosure on the title screen itself.

   A mode-select asks the player to make a decision BEFORE any of the
   information needed to make it exists — "Rush Hour" and "Survival Drive" are
   two meaningless phrases to someone who has never driven a metre. So run one
   has exactly one button on this screen, and the rest of the screen assembles
   itself as the player earns the context to read it. */
function paintModes() {
  const showModes = unlocked('modes');
  const mp = document.getElementById('modePick');
  if (mp) mp.style.display = showModes ? '' : 'none';
  const dc = document.getElementById('dailyCard');
  if (dc) dc.style.display = unlocked('daily') ? '' : 'none';
  const tg = document.getElementById('titleGarage');
  if (tg) tg.style.display = unlocked('shop') ? '' : 'none';
  const ts = document.getElementById('titleStats');
  if (ts) ts.style.display = (save.runs || 0) >= 1 ? '' : 'none';
  document.querySelectorAll('.mode').forEach((b) =>
    b.classList.toggle('on', b.dataset.rules === save.rules));
  if (hud.bestSurvival) {
    hud.bestSurvival.textContent = Math.round((save.bestBy.survival || {}).dist || 0) + ' m';
    hud.bestRush.textContent = Math.round((save.bestBy.rush || {}).dist || 0) + ' m';
  }
  const gw = document.getElementById('gearWrap');
  if (gw) gw.style.display = unlocked('gear') ? '' : 'none';
  const mw = document.getElementById('missionsWrap');
  if (mw) mw.style.display = unlocked('missions') ? '' : 'none';
  const fa = document.getElementById('faults');
  if (fa) fa.style.display = unlocked('faults') ? '' : 'none';
}

function paintDaily() {
  if (!hud.dailyCard) return;
  const st = dailyState();
  hud.dailyName.textContent = st.plan.mod.name;
  hud.dailyBlurb.textContent = st.plan.mod.blurb;
  hud.dailyMeta.textContent = routeById(st.plan.route).name + ' · '
    + vehicleById(st.plan.vehicle).name
    + (save.streak.n > 1 ? '  ·  ' + save.streak.n + ' DAY STREAK' : '');
  hud.dailyCard.classList.toggle('done', st.played);
  hud.dailyState.textContent = st.played
    ? 'DONE · ' + st.score.toLocaleString() : 'ONE ATTEMPT';
  hud.dailyBtn.textContent = st.played ? 'COME BACK TOMORROW' : 'RUN THE DAILY';
  hud.dailyBtn.disabled = st.played;
  hud.dailyBtn.style.opacity = st.played ? '.5' : '1';
}

function paintToggles() {
  document.querySelectorAll('[data-tog]').forEach((b) => {
    b.classList.toggle('on', !!save[b.dataset.tog]);
  });
  if (hud.motion) {
    hud.motion.value = String(save.motion);
    hud.motionVal.textContent = save.motion + '%';
  }
}
function toggleSetting(key) {
  save[key] = !save[key];
  writeSave();
  paintToggles();
  if (key === 'music') { if (save.music) audio.music.start(); else audio.music.stop(); }
  if (key === 'sound' && audio.engine) audio.engine.mute(!save.sound || S.paused || S.atTitle);
  if (save.sound) audio.chime(save[key] ? 4 : 1);
}

/* ============================================================ GEAR
   Consumables. Each answers a different question the player is asking in the
   moment, which is the test for whether an item earns its button:

     MORTAR   "that one, specifically, needs to not be there"
     SPRING   "I cannot solve this line — get me out"
     MAGNET   "I am safe, let me cash in"

   The mortar deliberately does NOT auto-target the biggest threat. It clears
   the next thing in YOUR lane, so aiming it is a decision about which lane you
   intend to be in — the item asks a question rather than answering one. */

// destroy one obstacle: shared by the single shot and the barrage
function vaporise(o) {
  if (!o || o.hit) return false;
  o.hit = true; o.scored = true; o.clipped = true;
  if (o.kind === 'block') {
    setInstance(blockMesh, o.inst, 0, -9999, 0, 0.0001);
    blockMesh.instanceMatrix.needsUpdate = true;
    if (blockBand) {
      setInstance(blockBand, o.inst, 0, -9999, 0, 0.0001);
      blockBand.instanceMatrix.needsUpdate = true;
    }
  } else if (o.mesh) {
    o.mesh.visible = false;
  }
  for (let i = 0; i < 12; i++) {
    dust.emit(o.x + (Math.random() - 0.5) * 3, heightAt(route, o.z) + 0.5 + Math.random() * 2,
      o.z + (Math.random() - 0.5) * 3,
      (Math.random() - 0.5) * 11, 2 + Math.random() * 7, (Math.random() - 0.5) * 11, 0.5);
  }
  return true;
}

// everything the mortar can legitimately remove: solid things in a lane.
// Bars span the road and ramps are helpful, so neither is a target.
function mortarTargets(lane, fromZ, toZ) {
  return flatContent.obs.filter((o) =>
    !o.hit && o.z > fromZ && o.z < toZ
    && o.kind !== 'bar' && o.kind !== 'ramp'
    && (o.kind === 'drifter'
      ? lane >= Math.min(o.from, o.to) && lane <= Math.max(o.from, o.to)
      : o.lane === lane));
}

/* Spend a passcode. On the ground the payoff is the tractor beam: a lane is
   highlighted and every solid thing in it for 100 m is lifted away, with a
   slipstream on the way through. */
function usePasscode() {
  if (S.codes <= 0) { banner('NO PASSCODE', 'bad'); return false; }
  if (S.mode !== 'flat') { banner('NOT HERE', 'bad'); return false; }
  S.codes--;
  S.beamT = 3.4; S.beamLane = S.targetLane; S.beamZ = S.z;
  const lifted = mortarTargets(S.targetLane, S.z + 6, S.z + 100);
  let n = 0;
  for (const o of lifted) if (vaporise(o)) n++;
  if (beamRig) beamRig.visible = true;
  addM(90, 'SLIPSTREAM');
  bumpCombo(); bumpStat('code');
  banner('WHAT WAS THAT', 'good');
  flash('#6BFFB2', 0.34);
  S.shake = Math.max(S.shake, 0.55);
  audio.chime(6); audio.whoosh();
  paintGear();
  return n;
}

function useGear(id, gesture) {
  if (!unlocked('gear')) return false;
  if (S.mode === 'dead' || S.paused || S.atTitle || S.seizeT > 0) return false;
  const have = gearCount(id);
  if (id === 'mortar') {
    // double-tap is the barrage. A two-second HOLD would have the player's own
    // thumb covering the road at 90 km/h, which is a strange thing to ask of
    // someone you have just told to watch for obstacles.
    const cost = gesture === 'double' ? 3 : 1;
    if (have < cost) { banner(have ? 'NEED 3 SHELLS' : 'NO SHELLS', 'bad'); return false; }
    if (S.mode !== 'flat') { banner('NOT ON THE GRADES', 'bad'); return false; }
    save.gear.mortar = have - cost;
    const reach = gesture === 'double' ? 100 : 60;
    const hits = mortarTargets(S.targetLane, S.z + 4, S.z + reach);
    let n = 0;
    for (const o of (gesture === 'double' ? hits : hits.slice(0, 1))) if (vaporise(o)) n++;
    S.mortarT = gesture === 'double' ? 0.9 : 0.35;
    S.mortarReach = reach;
    bumpStat('mortar', Math.max(1, n));
    banner(gesture === 'double' ? 'BARRAGE' : (n ? 'SHELL AWAY' : 'NOTHING IN LANE'), n ? 'good' : '');
    if (n) { addM(6 * n); bumpCombo(); flash('#F2A035', 0.18); S.shake = Math.max(S.shake, 0.45); }
    audio.crash();
  } else if (id === 'spring') {
    if (!have) { banner('NO SPRINGS', 'bad'); return false; }
    if (S.air) { banner('ALREADY UP', 'bad'); return false; }
    save.gear.spring = have - 1;
    S.air = true; S.vy = CFG.jumpV * 2.15; S.springT = 2.4;
    S.immune = Math.max(S.immune, 2.1);       // the whole point is that it saves you
    bumpStat('spring');
    banner('SPRING', 'good'); flash('#2FD3E2', 0.2);
    audio.whoosh(); burstDust(16, 3.2);
  } else if (id === 'magnet') {
    if (!have) { banner('NO MAGNETS', 'bad'); return false; }
    if (S.magnetT > 0) { banner('ALREADY PULLING', 'bad'); return false; }
    save.gear.magnet = have - 1;
    S.magnetT = 10;
    bumpStat('magnet');
    banner('MAGNET', 'good'); flash('#F5C445', 0.18);
    audio.chime(6);
  } else return false;
  writeSave();
  paintGear();
  return true;
}

/* ---- shop panes ---- */
function buy(cost, onOk) {
  if (save.coins < cost) return false;
  save.coins -= cost;
  onOk();
  writeSave(); paintGarage(); paintMeta(); paintGear();
  audio.chime(6);
  return true;
}
function denied(card) {
  card.classList.add('shake');
  setTimeout(() => card.classList.remove('shake'), 400);
  audio.chime(1);
}
function priceHTML(base, discounted) {
  return discounted
    ? '<span class="was">' + base + '</span><span class="deal">' + dealPrice(base) + ' ◆</span>'
    : base + ' ◆';
}

function paintGearShop() {
  for (const g of GEAR) {
    const on = isDeal('gear', g.id);
    const cost = on ? dealPrice(g.cost) : g.cost;
    const have = gearCount(g.id);
    const card = document.createElement('div');
    card.className = 'ucard';
    card.innerHTML = '<div class="utop"><b>' + g.icon + '  ' + g.name + '</b>'
      + '<span class="tag">' + have + ' / ' + g.cap + '</span></div>'
      + '<div class="ublurb">' + g.blurb + '</div>'
      + '<button class="btn ubuy" type="button">+' + g.pack + '  ·  ' + priceHTML(g.cost, on) + '</button>';
    card.querySelector('button').addEventListener('click', (e) => {
      e.stopPropagation();
      if (have >= g.cap) { denied(card); banner('FULL', 'bad'); return; }
      if (!buy(cost, () => {
        save.gear[g.id] = Math.min(g.cap, have + g.pack);
      })) denied(card);
    });
    hud.garageList.appendChild(card);
  }
}

function paintUpgrades() {
  const v = vehicleById(save.vehicle);
  const head = document.createElement('div');
  head.className = 'gsec';
  head.textContent = 'UPGRADING  ' + v.name + '  — upgrades stay with this vehicle';
  hud.garageList.appendChild(head);

  for (const t of UP_TRACKS) {
    const lvl = upLevel(v.id, t.id);
    const on = isDeal('up', t.id);
    const base = upCost(t.id, lvl);
    const cost = base === null ? null : (on ? dealPrice(base) : base);
    const card = document.createElement('div');
    card.className = 'ucard';
    let pips = '<div class="upips">';
    for (let i = 0; i < t.max; i++) pips += '<i class="' + (i < lvl ? 'on' : '') + '"></i>';
    pips += '</div>';
    card.innerHTML = '<div class="utop"><b>' + t.name + '</b>'
      + '<span class="tag">LV ' + lvl + ' / ' + t.max + '</span></div>'
      + pips
      + '<div class="ublurb">' + t.blurb + '</div>'
      + '<button class="btn ubuy' + (base === null ? ' max' : '') + '" type="button">'
      + (base === null ? 'MAXED' : 'UPGRADE  ·  ' + priceHTML(base, on)) + '</button>';
    if (base !== null) {
      card.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        if (!buy(cost, () => {
          save.up[v.id][t.id] = lvl + 1;
          applyVehicle(v.id);
          banner(t.name + '  LV ' + (lvl + 1), 'good');
        })) denied(card);
      });
    }
    hud.garageList.appendChild(card);
  }

  // the boost is account-wide, not per vehicle — it is the one purchase that
  // should never feel wasted when you switch cars
  const bl = save.boostLvl;
  const next = BOOST_TIERS[bl + 1];
  const bcard = document.createElement('div');
  bcard.className = 'ucard';
  let bp = '<div class="upips">';
  for (let i = 0; i < BOOST_TIERS.length; i++) bp += '<i class="' + (i <= bl ? 'on' : '') + '"></i>';
  bp += '</div>';
  bcard.innerHTML = '<div class="utop"><b>BOOST PACK</b><span class="tag">LV ' + bl
    + ' · ' + BOOST_TIERS[bl].t.toFixed(1) + 's</span></div>' + bp
    + '<div class="ublurb">Longer surge, and you smash through anything for all of it.'
    + (next ? ' Next: ' + next.t.toFixed(1) + 's.' : '') + '</div>'
    + '<button class="btn ubuy' + (next ? '' : ' max') + '" type="button">'
    + (next ? 'UPGRADE  ·  ' + next.cost + ' ◆' : 'MAXED') + '</button>';
  if (next) {
    bcard.querySelector('button').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!buy(next.cost, () => {
        save.boostLvl = bl + 1;
        applyVehicle(save.vehicle);
        banner('BOOST LV ' + (bl + 1), 'good');
      })) denied(bcard);
    });
  }
  hud.garageList.appendChild(bcard);
}

/* ============================================================ REST LOOP
   The car pulls in on its own. The player was asked whether they wanted to
   steer off an exit ramp at speed and said no, and they were right: a stop
   whose ENTRY is a skill test is not a break, and missing the turn would be
   the most annoying possible way to lose a repair.

   The pull-in is a short cinematic — the car drifts to the shoulder while the
   world slows — and then the menu opens over the live scene. */
function enterRest() {
  if (S.mode === 'dead' || S.seizeT > 0 || S.mode === 'fly') return;
  S.restT = 0; S.restZ = S.z;
  S.restPhase = 'pullin';
  S.mode = 'rest'; S.view = 'flat';
  S.air = false; S.vy = 0; S.y = 0;
  // park the station where the car will actually COME TO REST, not where it
  // is when the trigger fires — the pull-in covers most of a hundred metres
  /* Place the station AHEAD of where the car stops, not beside it.

     A phone in portrait has a horizontal field of view of about +/-14 degrees
     — the fov is vertical, and a 0.46 aspect throws most of it away. A wide
     forecourt parked alongside the car simply cannot share the frame with it;
     the first version put the canopy at NDC x = 1.06, four percent off the
     right edge, which is the most annoying possible place for it to be. */
    const stopZ = S.z + speed() * 1.4;
  if (restRig) {
    restRig.visible = true;
    S.restStationZ = stopZ + 16;
    S.restStationX = halfWidthAt(route, stopZ) + 7.5;
    restRig.visible = true;
    restRig.position.set(S.restStationX, heightAt(route, S.restStationZ), S.restStationZ);
  }
  document.body.classList.add('resting');
  banner('REST STOP', 'good');
  audio.chime(4);
  audio.music.duck(true);
}

function enterStore() {
  S.restPhase = 'store';
  S.restT = 0;
  S._restCoins0 = S.coins;
  if (storeRig) storeRig.visible = true;
  if (restRig) restRig.visible = false;
  document.body.classList.add('instore');
  // NOT `scene.fog = null` — the biome blender reads scene.fog.color every
  // frame and nulling it killed the entire update loop the moment the store
  // opened. Every material in the room already sets `fog: false`, which is the
  // correct way to say "this object is indoors".
  paintRest();
  hud.rest.classList.add('show');
  audio.tone('flat');
}

function leaveStore() {
  if (storeRig) storeRig.visible = false;
  document.body.classList.remove('instore');
  if (hud.shelf) hud.shelf.innerHTML = '';
}

function leaveRest(skipped) {
  hud.rest.classList.remove('show');
  leaveStore();
  S.restPhase = '';
  document.body.classList.remove('resting');
  audio.music.duck(false);
  if (skipped) {
    S.neglect = Math.min(NEGLECT_MAX, S.neglect + 1);
    banner(S.neglect >= 3 ? 'BADLY NEGLECTED' : 'DROVE ON BY', 'bad');
    popText('NEGLECT ×' + S.neglect, null, 'dmg');
  }
  const seg = segAt(route, S.z);
  const onFlat = seg.type === 'flat';
  S.mode = onFlat ? 'flat' : 'grade';
  S.view = onFlat ? 'flat' : 'grade';
  S.lanes = onFlat ? seg.lanes : 1;
  S.targetLane = onFlat ? Math.floor(S.lanes / 2) : 0;
  S.immune = Math.max(S.immune, 1.2);
  S.restT = 0;
  if (restRig) restRig.visible = false;
}

function buyRest(id) {
  const it = restItem(id);
  if (!it) return false;
  if (S.coins < it.cost) { banner('NOT ENOUGH COINS', 'bad'); audio.chime(1); return false; }
  S.coins -= it.cost;
  if (id === 'fuel') { S.M = momCap(); addM(0, 'TANKS FULL'); }
  else if (id === 'repair') repair(CFG.condMax * 0.5, 'PATCHED UP');
  else if (id === 'drink') { S.neglect = 0; popText('SHARP AGAIN', null, 'fix'); }
  else if (id === 'cheap') {
    S.neglect = 0;
    // "Expired Energy Drink", not alcohol. Identical mechanic — jittery camera,
    // lazy steering, a button to settle your stomach — without the mature
    // rating that drinking and vomiting would force on both app stores.
    S.wobbleT = 26;
    // full-screen distortion is the worst cybersickness trigger in the build,
    // so it obeys the motion slider and at 0% it simply does not happen
    if (motionScale() > 0.01) {
      document.body.style.setProperty('--wob', motionScale().toFixed(2));
      document.body.classList.add('wobbly');
    }
    banner('THAT TASTED WRONG', 'bad');
    popText('QUESTIONABLE', null, 'dmg');
  } else if (id === 'code') {
    S.codes++;
    bumpStat('rest');
    banner('PASSCODE ACQUIRED', 'good');
    popText('USE IT WHEN IT ASKS', null, 'fix');
  }
  audio.chime(5);
  paintRest();
  paintShelf();
  paintHud();
  return true;
}

/* Price tags pinned to the goods.

   The item is a real object in the room; the label is an HTML chip projected
   onto it every frame. Canvas text would be blurry at this size, costs a
   texture per string and is miserable to translate — a projected DOM chip is
   crisp, free, and taps like a button because it IS one. */
function paintShelf() {
  if (!hud.shelf || !storeGoods || S.restPhase !== 'store') return;
  const w = window.innerWidth, h = window.innerHeight;
  const place = [];
  for (const it of REST_ITEMS) {
    let el = hud.shelf.querySelector('[data-buy="' + it.id + '"]');
    const mesh = storeGoods[it.id];
    const gone = (it.id === 'repair' && !rulesById(S.rules).condition)
      || (it.id === 'code' && S.codes > 0);
    if (mesh) mesh.visible = !gone;
    if (gone) { if (el) el.remove(); continue; }
    if (!el) {
      el = document.createElement('button');
      el.className = 'tag3';
      el.dataset.buy = it.id;
      el.innerHTML = '<b>' + it.name + '</b><i>' + it.blurb + '</i>'
        + '<u>' + it.cost + ' \u25C6</u>';
      el.addEventListener('click', (e) => { e.stopPropagation(); buyRest(it.id); });
      hud.shelf.appendChild(el);
    }
    el.classList.toggle('broke', S.coins < it.cost);
    const sp = STORE_SPOTS[it.id];
    const v = _v3.set(0, 0, 0).setFromMatrixPosition(mesh.matrixWorld);
    v.y += sp.tagY;
    v.project(camera);
    const on = v.z < 1;
    el.style.display = on ? '' : 'none';
    if (!on) continue;
    place.push({ el, x: clamp((v.x * 0.5 + 0.5) * w, 0, w), y: (-v.y * 0.5 + 0.5) * h });
  }
  const n = place.length;
  if (!n) return;

  /* Fit the stack to the frame, then de-collide.

     Hand-tuning each label's height was a losing game: the five items sit at
     different depths, so perspective moves their labels around as the camera
     dollies in, and any set of offsets that works at the end of the move
     overlaps at the start. But sorting and pushing downward is only half the
     answer — on a short viewport five full cards physically do not fit, and
     the old code happily pushed the top two off the screen to make room.

     So the size is chosen before the positions are. Try the full card; if the
     column would not fit, drop the blurb line; if that still would not fit,
     close the gaps and eat into the margins. Every branch ends with a column
     that provably fits, so the de-collision pass can never push anything out
     of frame. Heights are MEASURED, not assumed: the fonts are rem-based, so
     the user's text-size setting moves them. */
  const m = shelfMetrics(place[0].el, w, h);
  const cand = [
    { comp: false, tag: m.full, gap: 8, top: Math.min(64, h * 0.16), bot: Math.min(132, h * 0.21) },
    { comp: true, tag: m.comp, gap: 8, top: Math.min(64, h * 0.16), bot: Math.min(132, h * 0.21) },
    { comp: true, tag: m.comp, gap: 3, top: Math.min(34, h * 0.10), bot: Math.min(46, h * 0.12) },
    { comp: true, tag: m.comp, gap: 0, top: 4, bot: 4 },
  ];
  let fit = cand[cand.length - 1];
  for (const c of cand) {
    if (n * c.tag + (n - 1) * c.gap <= h - c.top - c.bot) { fit = c; break; }
  }
  hud.shelf.classList.toggle('compact', fit.comp);

  const row = fit.tag + fit.gap;
  // `top` positions the tag's BOTTOM edge (the chip is translated -100%), so
  // the first label's anchor sits one tag-height below the top margin.
  const lo = fit.top + fit.tag;
  const hi = Math.max(lo, h - fit.bot);
  place.sort((a, b2) => a.y - b2.y);
  for (const q of place) q.y = clamp(q.y, lo, hi);
  for (let i = 1; i < n; i++) {
    if (place[i].y - place[i - 1].y < row) place[i].y = place[i - 1].y + row;
  }
  const over = place[n - 1].y - hi;
  if (over > 0) for (const q of place) q.y -= over;
  for (const q of place) {
    // half-width plus a margin, so a centred tag can never leave the screen
    const half = q.el.offsetWidth / 2 + 4;
    q.el.style.left = clamp(q.x, half, Math.max(half, w - half)).toFixed(0) + 'px';
    q.el.style.top = Math.max(lo, q.y).toFixed(0) + 'px';
  }
}

/* Measuring costs a forced layout, so it happens once per viewport rather than
   once per frame. Both variants are measured together because choosing between
   them needs both numbers. */
let _shelfM = { key: '', full: 56, comp: 26 };
function shelfMetrics(el, w, h) {
  const key = w + 'x' + h;
  if (_shelfM.key === key) return _shelfM;
  const was = hud.shelf.classList.contains('compact');
  hud.shelf.classList.remove('compact');
  const full = el.offsetHeight || 56;
  hud.shelf.classList.add('compact');
  const comp = el.offsetHeight || 26;
  hud.shelf.classList.toggle('compact', was);
  _shelfM = { key, full, comp };
  return _shelfM;
}

function paintRest() {
  if (!hud.restList) return;
  hud.restCoins.textContent = String(S.coins);
  hud.restNeglect.textContent = S.neglect
    ? 'NEGLECT ×' + S.neglect + ' — sloppy steering'
      + (rulesById(S.rules).condition ? ' and every knock hurts more' : '')
    : 'The car is in good order.';
  hud.restNeglect.className = S.neglect ? 'bad' : '';
  hud.restList.innerHTML = '';
  for (const it of REST_ITEMS) {
    // a repair stall in a mode with no damage is a shop selling nothing
    if (it.id === 'repair' && !rulesById(S.rules).condition) continue;
    if (it.id === 'code' && S.codes > 0) continue;
    const can = S.coins >= it.cost;
    const card = document.createElement('div');
    card.className = 'rcard' + (can ? '' : ' broke');
    card.innerHTML = '<span class="ri">' + it.icon + '</span>'
      + '<span class="rtx"><b>' + it.name + '</b><i>' + it.blurb + '</i></span>'
      + '<span class="rc">' + it.cost + ' \u25C6</span>';
    card.addEventListener('click', (e) => { e.stopPropagation(); buyRest(it.id); });
    hud.restList.appendChild(card);
  }
}

function updateRest(dt) {
  S.restT += dt;
  // slow to a halt on the shoulder, then hand over to the menu
  const k = clamp(S.restT / 2.2, 0, 1);
  S.M = Math.max(60, S.M * (1 - dt * 1.2));
  S.z += speed() * dt * (1 - k * 0.92);
  S.x = lerp(S.x, halfWidthAt(route, S.z) + 3.2, damp(1.8, dt));
  S.roll = lerp(S.roll, 0.05, damp(2, dt));
  updateCarTransform(dt);
  if (S.restT > 2.2 && S.restPhase === 'pullin') enterStore();
}

/* ============================================================ FLIGHT LOOP */
function startFlight() {
  if (S.mode === 'dead' || S.seizeT > 0) return;
  // 2x by default, and faster the deeper you already are — the flight should
  // read as an escalation, not as a rest stop that slows the game down
  S.flyMul = clamp(1.9 + (S.ramp - 1) * 0.55, 1.9, 3.0);
  S.mode = 'fly'; S.flyPhase = 'launch'; S.flyT = 0;
  S.air = true; S.vy = 17; S.y = Math.max(S.y, 0.4);
  S.flyPitch = 0; S.flyBank = 0; S.flyLift = 0; S.flyRings = 0;
  S.immune = Math.max(S.immune, CFG.flyEnter + 0.6);
  S.flyRoute = makeFlyRoute(S.z, clamp(S.M / CFG.speedK, CFG.vMin, CFG.vMax) * S.flyMul);
  buildFlyMeshes(S.flyRoute);
  if (glider) glider.visible = true;
  document.body.classList.add('flying');
  hud.flyWrap.classList.add('show');
  banner('WINGS OUT', 'good');
  if (!save.tut.fly) {
    hud.flyHint.classList.add('show');
    clearTimeout(hud._fh);
    hud._fh = setTimeout(() => hud.flyHint.classList.remove('show'), 5200);
    save.tut.fly = 1; writeSave();
  }
  audio.whoosh(); audio.chime(6);
  flash('#2FD3E2', 0.3);
  S.shake = Math.max(S.shake, 0.5);
  bumpStat('fly');
}

function endFlight() {
  S.flyPhase = 'land';
  banner('COMING DOWN', 'good');
  audio.whoosh();
}

function updateFly(dt) {
  S.flyT += dt;
  S.ramp = S.flyMul;
  // the world below keeps changing biome even though the gates are skipped
  const below = segAt(route, S.z);
  if (below.biome !== S.biome) { setBiome(below.biome, false); audio.music.setBiome(below.biome); }

  // --- altitude is the only thing the thumb controls, and it is the whole game
  const up = keys['ArrowUp'] || keys['w'] || pedal.right ? 1 : 0;
  const down = keys['ArrowDown'] || keys['s'] || pedal.left ? 1 : 0;
  const wantLift = (up - down) * CFG.flyLift;

  if (S.flyPhase === 'launch') {
    S.y += S.vy * dt;
    S.vy -= 9 * dt;
    if (S.flyT >= CFG.flyEnter) { S.flyPhase = 'cruise'; S.flyT = 0; S.vy = 0; }
  } else if (S.flyPhase === 'cruise') {
    S.flyLift += (wantLift - S.flyLift * CFG.flyDamp) * dt;
    // a constant gentle sink, easily out-climbed. Without it, neutral thumb
    // means neutral altitude and the phase becomes a cutscene you watch —
    // the sink is what makes holding a height a decision
    S.y = clamp(S.y + (S.flyLift - CFG.flySink) * dt, CFG.flyLow, CFG.flyHigh);
    if (S.y <= CFG.flyLow || S.y >= CFG.flyHigh) S.flyLift *= 0.3;
    // lateral drift: free movement across the corridor rather than lanes,
    // because lanes are the thing this phase exists to stop doing
    const l = keys['ArrowLeft'] || keys['a'] ? 1 : 0;
    const r = keys['ArrowRight'] || keys['d'] ? 1 : 0;
    S.x = clamp(S.x + (r - l) * CFG.flySide * dt, -CFG.flyBand, CFG.flyBand);
    S.flyBank = lerp(S.flyBank, (r - l) * 0.5, damp(6, dt));
    if (S.flyT >= CFG.flyTime) endFlight();
  } else {
    // the descent is a guaranteed-survivable glide back onto a road that has
    // been there the whole time
    S.y = Math.max(0, S.y - Math.max(9, S.y * 1.5) * dt);
    S.flyBank = lerp(S.flyBank, 0, damp(4, dt));
    if (S.y <= 0.02) {
      /* Nineteen seconds at 2x is about a kilometre of route, so you do NOT
         land where you took off — you land wherever the map has got to, and
         that is frequently a climb. Landing in flat mode on a climb was the
         first thing this did, and the car promptly stalled and seized.
         Rejoin whatever the road is actually doing. */
      const seg = segAt(route, S.z);
      const onFlat = seg.type === 'flat';
      S.mode = onFlat ? 'flat' : 'grade';
      S.view = onFlat ? 'flat' : 'grade';
      S.y = 0; S.vy = 0; S.air = false; S.pitch = 0; S.pitchVel = 0; S.roll = 0;
      S.flyPhase = ''; S.ramp = rampAt(S.z, rulesById(S.rules));
      S.immune = Math.max(S.immune, 1.1);
      S.stallT = 0;
      // and arrive with enough momentum to actually be driving, since the
      // flight neither earned nor spent any
      S.M = Math.max(S.M, 230);
      S.lastGateZ0 = seg.z0;                 // no instant gate on touchdown
      S.lanes = onFlat ? seg.lanes : 1;
      S.targetLane = onFlat ? Math.floor(S.lanes / 2) : 0;
      S.x = onFlat ? laneX(S.targetLane, S.lanes) : 0;
      if (glider) glider.visible = false;
      document.body.classList.remove('flying');
      hud.flyWrap.classList.remove('show');
      hud.flyHint.classList.remove('show');
      clearFlyMeshes();
      const bonus = Math.round(S.flyRings * 9);
      if (bonus) { addM(bonus, 'FLIGHT BONUS'); }
      banner('WHEELS DOWN', 'good');
      burstDust(18, 3.4); audio.thud();
      S.flyRoute = null;
      return;
    }
  }

  S.flyPitch = lerp(S.flyPitch, clamp(S.flyLift * 0.012, -0.32, 0.32), damp(5, dt));
  S.pitch = S.flyPitch;
  S.roll = S.flyBank;
  {
    const dz = speed() * dt;
    S.z += dz;
    S.line = 0;
    updateFlow(dz);
  }

  const fr = S.flyRoute;
  if (fr) {
    for (const g of fr.rings) {
      if (g.taken) continue;
      const dz = g.z - S.z;
      if (dz > 6 || dz < -6) continue;
      const d = Math.hypot(S.x - g.x, S.y - g.y);
      if (d < g.r) {
        g.taken = 1;
        if (g.mesh) g.mesh.visible = false;
        S.flyRings++;
        S.coins += 6; bumpStat('coins', 6);
        addBoost(5); bumpCombo();
        popText('RING ×' + S.flyRings, 6, 'gold');
        for (let i = 0; i < 10; i++) {
          coinBurst.emit(g.x, g.y, g.z, (Math.random() - 0.5) * 9,
            (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, 0.5);
        }
        audio.coin(Math.min(6, S.flyRings));
      }
    }
    for (const h of fr.hazards) {
      if (h.hit) continue;
      const dz = h.z - S.z;
      if (h.mesh) {
        h.mesh.position.set(h.x + Math.sin(S.flyT * 1.2 + h.phase) * 3.2, h.y, h.z);
        h.mesh.rotation.y += dt * 2.2;
      }
      if (dz > 4 || dz < -4) continue;
      const hx = h.x + Math.sin(S.flyT * 1.2 + h.phase) * 3.2;
      if (Math.hypot(S.x - hx, S.y - h.y) < h.r + 1.4) {
        h.hit = true;
        if (h.mesh) h.mesh.visible = false;
        // never fatal — see makeFlyRoute. A break that can kill you is not one.
        addM(-70, 'CLIPPED A DRONE');
        breakChain(); S.shake = Math.max(S.shake, 0.75);
        kick(S.x > hx ? 1 : -1, 0, 0.5);
        burstSparks(20); flash('#FF5A3C', 0.22); audio.crash();
      }
    }
  }
  updateCarTransform(dt);
}

/* ------------------------------------------------------------ pause */
function togglePause(force) {
  if (S.mode === 'dead' || S.atTitle) return;
  S.paused = force === undefined ? !S.paused : force;
  hud.pause.classList.toggle('show', S.paused);
  if (audio.engine) audio.engine.mute(S.paused);
  if (S.paused) audio.music.duck(true); else audio.music.duck(false);
}

/* ------------------------------------------------------------ garage */
function openGarage(open) {
  hud.garage.classList.toggle('show', open);
  if (open) paintGarage();
}
let shopTab = 'gear';

function paintGear() {
  if (!hud.gearBar) return;
  hud.gearBar.innerHTML = '';
  for (const g of GEAR) {
    const n = gearCount(g.id);
    const el = document.createElement('div');
    el.className = 'gitem' + (n ? '' : ' empty')
      + (g.id === 'mortar' && n >= 3 ? ' hot' : '');
    el.innerHTML = '<span class="gi">' + g.icon + '</span>'
      + '<span class="gn">' + g.name + '</span>'
      + '<span class="gc">' + n + '</span>';
    let tapT = 0, tapTimer = null;
    const fire = (gesture) => { audio.ensure(); useGear(g.id, gesture); };
    const onTap = (e) => {
      e.stopPropagation(); e.preventDefault();
      if (g.id !== 'mortar') { fire('single'); return; }
      // double-tap on the mortar is the barrage. 260 ms is comfortably inside
      // the window people actually double-tap in, and comfortably outside the
      // rate anyone fires single shells at.
      const t = performance.now();
      if (t - tapT < 260) {
        clearTimeout(tapTimer); tapT = 0; fire('double');
      } else {
        tapT = t;
        tapTimer = setTimeout(() => { tapT = 0; fire('single'); }, 260);
      }
    };
    el.addEventListener('touchstart', onTap, { passive: false });
    el.addEventListener('mousedown', onTap);
    hud.gearBar.appendChild(el);
  }
  const hint = document.createElement('div');
  hint.className = 'hint2';
  hint.textContent = 'mortar: tap 1 · double-tap 100 m';
  hud.gearBar.appendChild(hint);
}

function paintGarage() {
  hud.garageCoins.textContent = String(save.coins);
  document.querySelectorAll('#shopTabs button').forEach((b) =>
    b.classList.toggle('on', b.dataset.tab === shopTab));

  const deal = dealOfDay();
  const dealName = deal.pick.kind === 'gear'
    ? gearById(deal.pick.id).name : UP_TRACKS.find((t) => t.id === deal.pick.id).name;
  hud.dealRow.innerHTML = "TODAY'S DEAL — <b>" + dealName + "</b> at "
    + Math.round(deal.off * 100) + '% off. Back to full price at midnight UTC.';

  hud.mapList.style.display = shopTab === 'map' ? '' : 'none';
  hud.garageList.style.display = shopTab === 'map' ? 'none' : '';

  hud.mapList.innerHTML = '';
  for (const r of ROUTES) {
    const active = save.route === r.id;
    const card = document.createElement('div');
    card.className = 'mcard' + (active ? ' active' : '');
    card.innerHTML = '<div class="vtop"><b>' + r.name + '</b>' +
      (active ? '<span class="tag on">RUNNING</span>' : '<span class="tag">SELECT</span>') + '</div>' +
      '<div class="vblurb">' + r.blurb + '</div>';
    card.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!active) { switchRoute(r.id); openGarage(false); audio.chime(4); }
    });
    hud.mapList.appendChild(card);
  }

  hud.garageList.innerHTML = '';
  if (shopTab === 'gear') { paintGearShop(); return; }
  if (shopTab === 'up') { paintUpgrades(); return; }
  if (shopTab === 'map') return;
  for (const v of VEHICLES) {
    const owned = save.owned.indexOf(v.id) >= 0;
    const active = save.vehicle === v.id;
    const card = document.createElement('div');
    card.className = 'vcard' + (active ? ' active' : '') + (owned ? '' : ' locked');
    const flat = Math.round((v.lane / 15.5) * 100);
    const climb = Math.round(((v.climb - 0.40) / 0.30) * 100);
    // armour is damage TAKEN, so the bar shows toughness: 1/armour, normalised
    const tough = Math.round(clamp((1 / (v.armour || 1) - 0.6) / 0.9, 0, 1) * 100);
    card.innerHTML =
      '<div class="vtop"><b>' + v.name + '</b>' +
      (active ? '<span class="tag on">EQUIPPED</span>'
        : owned ? '<span class="tag">OWNED</span>'
        : '<span class="tag cost">' + v.cost + '</span>') + '</div>' +
      '<div class="vblurb">' + v.blurb + '</div>' +
      '<div class="vbars">' +
        '<span>LANE</span><i><u style="width:' + flat + '%"></u></i>' +
        '<span>CLIMB</span><i><u class="c" style="width:' + climb + '%"></u></i>' +
        '<span>BUILD</span><i><u class="t" style="width:' + tough + '%"></u></i>' +
      '</div>';
    card.addEventListener('click', (e) => {
      e.stopPropagation();
      if (owned) { save.vehicle = v.id; applyVehicle(v.id); writeSave(); paintGarage(); audio.chime(3); }
      else if (save.coins >= v.cost) {
        save.coins -= v.cost; save.owned.push(v.id); save.vehicle = v.id;
        applyVehicle(v.id); writeSave(); paintGarage(); paintMeta();
        banner('UNLOCKED  ' + v.name, 'good'); audio.chime(6);
      } else { card.classList.add('shake'); setTimeout(() => card.classList.remove('shake'), 400); }
    });
    hud.garageList.appendChild(card);
  }
}

/* ------------------------------------------------------------ missions ui */
function paintMissions() {
  if (!hud.missions) return;
  hud.missions.innerHTML = '';
  for (const m of save.missions) {
    const def = missionDef(m.id);
    if (!def) continue;
    const row = document.createElement('div');
    row.className = 'mrow' + (m.done ? ' done' : '');
    const pct = clamp(m.progress / m.goal, 0, 1) * 100;
    row.innerHTML = '<span class="mtxt">' + def.text(m.goal) + '</span>' +
      '<span class="mnum">' + Math.min(m.progress, m.goal) + '/' + m.goal + '</span>' +
      '<i class="mbar"><u style="width:' + pct + '%"></u></i>';
    hud.missions.appendChild(row);
  }
  if (hud.lvl) hud.lvl.textContent = 'LV ' + save.level + '  ×' + save.mult.toFixed(1);
}

/* ------------------------------------------------------------ transforms */
function updateCarTransform(dt) {
  const baseY = heightAt(route, S.z);
  S.suspV += (-S.susp * 260 - S.suspV * 22) * dt;
  S.susp += S.suspV * dt;

  carGroup.position.set(S.x, baseY + S.y - S.susp * 0.5, S.z);

  const g = gradeAt(route, S.z);
  if (S.air && S.view === 'grade') {
    // pitch is under player control while airborne on a grade
  } else if (S.air) {
    S.pitch = lerp(S.pitch, clamp(S.vy * 0.022, -0.34, 0.34), damp(5, dt));
  } else {
    S.pitch = lerp(S.pitch, Math.atan(g), damp(14, dt));
  }
  carGroup.rotation.set(-S.pitch, 0, -S.roll);

  const body = carGroup.userData.body;
  if (body) body.position.y = -S.susp * 0.35;

  const wr = speed() * dt * 1.25;
  for (let i = 0; i < wheelHubs.length; i++) {
    const h = wheelHubs[i];
    h.rotation.x -= wr;
    h.position.y = 0.8 + (S.air ? 0 : Math.sin(S.z * 0.6 + i * 1.7) * 0.045) + S.susp * 0.28;
  }
  for (const b of brakeLights) b.material.emissiveIntensity = S.brake > 0 ? 4.5 : 0.5;

  if (carShadow) {
    carShadow.position.set(S.x, baseY + 0.06, S.z);
    const t = clamp(1 - S.y / 7, 0.25, 1);
    carShadow.scale.set(t, t, 1);
    carShadow.material.opacity = 0.34 * t;
    carShadow.visible = !inChasm(S.z);
  }
}

const CAM_PORT = { k0: 1.2, kw: 0.15, dx: 9, dz: -30, look: 22, y: 6.5, ly: 1.5, clear: 3.5 };
function updateCamera(dt) {
  const p0 = carGroup.position;
  const gradeView = S.view === 'grade';
  if (earthWall) earthWall.visible = gradeView || S.mode === 'gate';
  if (rails) rails.visible = !gradeView;
  if (terrainNear) terrainNear.visible = !gradeView;
  for (let i = 0; i < nearOccluders.length; i++) nearOccluders[i].visible = !gradeView;

  const wide = (S.lanes - 3) * 0.8;
  // fov is VERTICAL, so a portrait phone loses horizontal reach and the car
  // swells to fill the screen. Back off and climb as the screen narrows, and
  // look further down the road, so the same amount of track is readable on a
  // phone as on a laptop.
  const port = clamp((1.10 - camera.aspect) / 0.50, 0, 1);
  const flatPos = new THREE.Vector3(p0.x * 0.5,
    p0.y + 4.9 + wide * 0.5 + port * 2.6,
    p0.z - 11.9 - wide - port * 7.5);
  const flatLook = new THREE.Vector3(p0.x * 0.28, p0.y + 1.6 + port * 0.5, p0.z + 19 + port * 6);
  const back = S.chasing ? 16 : 0;
  // How square the profile can be is decided by the screen, not by taste. A
  // true side-on view makes the hill legible — the road crosses the frame
  // instead of receding into it — but it only shows enough road ahead when
  // the screen is wide, because fov is vertical and horizontal reach scales
  // with aspect. So: square up on landscape, keep the old three-quarter tilt
  // on a portrait phone, and slide continuously between the two.
  const prof = clamp((camera.aspect - 0.72) / 0.86, 0, 1);
  /* PORTRAIT. The true side view needs a wide screen: fov is vertical, so at
     aspect 0.46 the frame covers only ~21 degrees horizontally, and a camera 26 m
     to the side looking 10 m ahead put the CAR ITSELF off the left edge (NDC x
     -1.7 to -2.0 at every aspect under ~1.0; Android is locked to portrait). The
     player drove a car they could not see. Below aspect ~1.1 the camera moves to a
     rear three-quarter chase, low and left of the car: the car sits lower-left
     (NDC x -0.3 to -0.7 across every portrait aspect) and the road runs away
     up-frame. It blends back to the side view over 1.05-1.2 (checks hold the car
     on screen at every aspect). */
  const pk = clamp((CAM_PORT.k0 - camera.aspect) / CAM_PORT.kw, 0, 1);
  const sideDist = lerp(lerp(26, 36, prof), CAM_PORT.dx, pk) + back * 0.25;
  const sideZ = lerp(lerp(1, 5.5, prof), CAM_PORT.dz, pk), lookZ = lerp(lerp(10, 7.5, prof), CAM_PORT.look, pk);
  let camY = p0.y + lerp(lerp(6.2, 4.4, prof), CAM_PORT.y, pk) + back * 0.12;
  let lookY = p0.y + lerp(lerp(2.0, 2.6, prof), CAM_PORT.ly, pk);
  if (pk > 0) {
    // the chase camera sits well behind the car: on a descent the hillside there is
    // HIGHER than the car, so keep the lens clear of the ground, and aim at the
    // road ahead rather than a fixed height above the car
    camY = Math.max(camY, heightAt(route, p0.z + sideZ) + CAM_PORT.clear);
    lookY += (heightAt(route, p0.z + lookZ) - p0.y) * 0.6 * pk;
  }
  const sidePos = new THREE.Vector3(p0.x - sideDist, camY, p0.z + sideZ - back * 0.7);
  const sideLook = new THREE.Vector3(p0.x, lookY, p0.z + lookZ - back * 1.05);

  /* Inside the store the camera is a person walking in from the door: a slow
     dolly forward with a little sway, aimed at the shelves. It is deliberately
     NOT a locked-off product shot — the drift is what makes it read as a place
     you are standing in rather than a menu with a picture behind it. */
  if (S.mode === 'rest' && S.restPhase === 'store') {
    const t = clamp(S.restT / 2.6, 0, 1), e = easeInOut(t);
    const o = STORE_ORIGIN;
    const sway = Math.sin(S.restT * 0.7) * 0.22;
    camera.position.set(o.x + sway * 0.5, o.y + 2.4 + Math.sin(S.restT * 1.1) * 0.05,
      o.z + lerp(11.5, 7.4, e));
    camera.userData.look = camera.userData.look || new THREE.Vector3();
    // aim a little high: the shop lives in the upper half of a portrait frame
    // and an empty expanse of floor is not what anyone came in to look at
    camera.userData.look.set(o.x + sway * 0.7, o.y + lerp(2.6, 2.45, e), o.z - 9.0);
    camera.lookAt(camera.userData.look);
    camera.fov = lerp(camera.fov, 62, damp(3, dt));
    camera.updateProjectionMatrix();
    return;
  }

  // the rest stop frames the forecourt rather than the road ahead: the car has
  // stopped, so a camera still staring down the carriageway has nothing to say
  if (S.mode === 'rest') {
    const t = clamp(S.restT / 2.4, 0, 1);
    // and point the camera AT the station once the car has stopped, rather than
    // down a carriageway the car is no longer travelling
    const rp = new THREE.Vector3(p0.x - 15 - t * 5, p0.y + 5.5 + t * 3, p0.z - 19 + t * 3);
    const rl = new THREE.Vector3(
      lerp(p0.x, S.restStationX === undefined ? p0.x : S.restStationX, t * 0.62),
      p0.y + lerp(2.2, 3.8, t),
      lerp(p0.z + 9, S.restStationZ === undefined ? p0.z + 9 : S.restStationZ, t * 0.7));
    const kk = damp(2.6, dt);
    camera.position.lerp(rp, kk);
    camera.userData.look = camera.userData.look || rl.clone();
    camera.userData.look.lerp(rl, kk);
    camera.lookAt(camera.userData.look);
    camera.fov = lerp(camera.fov, 58, damp(2, dt));
    camera.updateProjectionMatrix();
    skyMesh.position.copy(camera.position);
    const tr = carGroup.position, dr = biomeCur.sunDir;
    sunLight.position.set(tr.x + dr.x * 120, tr.y + dr.y * 120, tr.z + dr.z * 120);
    sunLight.target.position.copy(tr);
    sunLight.target.updateMatrixWorld();
    return;
  }

  // the flight gets its own framing: further back, higher, wider, and looking
  // down the corridor rather than at the road, because the road is no longer
  // the thing you are steering relative to
  if (S.mode === 'fly') {
    const back = 22 + port * 9;
    const fp = new THREE.Vector3(p0.x * 0.35, p0.y + 7.5 + port * 2, p0.z - back);
    const fl = new THREE.Vector3(p0.x * 0.2, p0.y + 2.0, p0.z + 42);
    const kk = damp(6, dt);
    camera.position.lerp(fp, kk);
    camera.userData.look = camera.userData.look || fl.clone();
    camera.userData.look.lerp(fl, kk);
    camera.lookAt(camera.userData.look);
    camera.fov = lerp(camera.fov, 72 + Math.min(8, (speed() - 30) * 0.2) * motionScale(), damp(3, dt));
    camera.updateProjectionMatrix();
    skyMesh.position.copy(camera.position);
    const t3 = carGroup.position, d3 = biomeCur.sunDir;
    sunLight.position.set(t3.x + d3.x * 120, t3.y + d3.y * 120, t3.z + d3.z * 120);
    sunLight.target.position.copy(t3);
    sunLight.target.updateMatrixWorld();
    return;
  }

  let p, l;
  if (S.mode === 'gate') {
    const t = easeInOut(clamp((S.gateT - CFG.gateDur * 0.2) / (CFG.gateDur * 0.55), 0, 1));
    const from = S.gateTo === 'grade' ? { p: flatPos, l: flatLook } : { p: sidePos, l: sideLook };
    const to = S.gateTo === 'grade' ? { p: sidePos, l: sideLook } : { p: flatPos, l: flatLook };
    p = from.p.clone().lerp(to.p, t); l = from.l.clone().lerp(to.l, t);
  } else if (gradeView) { p = sidePos; l = sideLook; }
  else { p = flatPos; l = flatLook; }

  const k = damp(12, dt);
  const snap = S.mode === 'gate' || camera.position.distanceTo(p) > 40;
  camera.position.lerp(p, snap ? 1 : k);
  camera.userData.look = camera.userData.look || l.clone();
  camera.userData.look.lerp(l, snap ? 1 : k);

  camera.lookAt(camera.userData.look);

  /* ---- shake, done the way Eiserloh describes it (GDC 2016) ------------
     `S.shake` is TRAUMA, not amplitude, and the applied shake is trauma
     SQUARED. That exponent is the whole trick: trauma 0.3 gives ~9% shake and
     trauma 0.9 gives ~81%, so the constant drizzle of small events stops
     turning the camera to mush and a real crash still hits like one.

     It is rotational, not positional. Translating a 3D camera reads as the
     world sliding; rolling and yawing it reads as the driver being thrown
     about. And it is driven by smooth noise rather than Math.random(), so it
     is a shudder rather than a buzz — and it is deterministic, which is what
     lets a recorded ghost replay the same camera. */
  if (S.shake > 0.0005) {
    S.shake = Math.max(0, S.shake - dt * 1.9);
    const amt = S.shake * S.shake * motionScale();
    if (amt > 0.0002) {
      const t = performance.now() * 0.001;
      camera.rotateZ(shakeNoise(t * 26, 11) * amt * 0.10);
      camera.rotateX(shakeNoise(t * 23, 37) * amt * 0.055);
      camera.rotateY(shakeNoise(t * 29, 71) * amt * 0.055);
    }
  }
  /* ---- camera kick ----
     A directional impulse pointing away from what hit you, decaying fast.
     Shake says "something happened"; kick says "something happened THERE".
     Vlambeer's talk lists them as separate layers for exactly that reason. */
  if (S.kick > 0.0005) {
    S.kick = Math.max(0, S.kick - dt * 7.5);
    const kk = S.kick * motionScale();
    camera.position.x += S.kickX * kk;
    camera.position.y += S.kickY * kk;
  }

  // FOV climbs with speed — the strongest speed cue there is, and also the
  // strongest nausea trigger, so it is the first thing the motion slider cuts
  const fovKick = Math.min(10, (speed() - 18) * 0.42) + (S.redline ? 4 : 0);
  const targetFov = S.mode === 'grade' ? 44
    : 58 + Math.max(0, fovKick) * motionScale();
  camera.fov = lerp(camera.fov, targetFov, damp(3, dt));
  camera.updateProjectionMatrix();

  skyMesh.position.copy(camera.position);

  // the shadow frustum rides with the car so 2048px covers only what matters
  const t2 = carGroup.position, d = biomeCur.sunDir;
  sunLight.position.set(t2.x + d.x * 90, t2.y + d.y * 90, t2.z + d.z * 90);
  sunLight.target.position.copy(t2);
  sunLight.target.updateMatrixWorld();
}

/* ------------------------------------------------------------ hud */
function paintMeta() {
  hud.best.textContent = Math.round(save.best) + ' m';
  hud.bank.textContent = String(save.coins);
  hud.runs.textContent = String(save.runs);
  if (hud.skill) hud.skill.textContent = (skillOf() * 100).toFixed(0) + '%  ·  pace ×'
    + speedScale().toFixed(2);
  if (hud.ratingCard) {
    const n = ratingN();
    hud.ratingCard.style.display = n ? '' : 'none';
    hud.ratingN.textContent = rating().toLocaleString();
    // an incomplete rating must SAY it is incomplete, or a sample of one
    // reads as a verdict
    hud.ratingLbl.textContent = n >= 5 ? 'RATING · last 5 runs'
      : 'RATING · ' + n + ' of 5 runs in';
  }
}

function paintHud() {
  if (hud.score) hud.score.textContent = (S.mode === 'dead' ? S.score : runScore()).toLocaleString();
  hud.mom.textContent = Math.round(S.M);
  hud.dist.textContent = Math.round(S.z) + ' m';
  hud.spd.textContent = Math.round(speed() * 3.6) + ' km/h';
  hud.coins.textContent = String(S.coins);
  hud.lanes.textContent = S.lanes + ' LANE';

  const c = condK();
  hud.condBar.style.transform = 'scaleX(' + c + ')';
  hud.condPct.textContent = Math.round(c * 100) + '%';
  if (S.mode === 'fly' && hud.flyAltBar) {
    hud.flyAltBar.style.height =
      (clamp((S.y - CFG.flyLow) / (CFG.flyHigh - CFG.flyLow), 0, 1) * 100).toFixed(1) + '%';
    hud.flyTimeBar.style.transform = 'scaleX('
      + (S.flyPhase === 'cruise' ? clamp(1 - S.flyT / CFG.flyTime, 0, 1) : 1) + ')';
    hud.flyRings.textContent = S.flyRings + (S.flyRings === 1 ? ' RING' : ' RINGS');
  }
  if (hud.rampBar) {
    hud.rampBar.style.transform = 'scaleX('
      + clamp((S.ramp - 1) / Math.max(0.01, rulesById(S.rules).rampMax - 1), 0, 1) + ')';
    hud.rampVal.textContent = '\u00D7' + S.ramp.toFixed(2);
  }
  const cPct = c * 100;
  hud.momWrap.classList.toggle('hurt', cPct < CFG.smokeAt && cPct > CFG.limpAt);
  hud.momWrap.classList.toggle('crit', cPct <= CFG.limpAt);
  if (S.dmgFlash > 0) {
    hud.dmgFlash.style.opacity = String(S.dmgFlash);
    // wall-clock decay: a per-frame decrement made the flash half as long on
    // a 120 Hz panel as on a 60 Hz one
    const nowMs = performance.now();
    const d = Math.min(0.1, (nowMs - (S._flashAt || nowMs)) / 1000);
    S._flashAt = nowMs;
    S.dmgFlash = Math.max(0, S.dmgFlash - d * 3.2);
  } else { S._flashAt = 0; }

  /* THE GHOST, RE-POINTED.

     A randomised field experiment (n=3,762, 188 leaderboards) found three
     things that contradict how almost everyone builds this:

       - Being ON a leaderboard, by itself, had NO significant effect on
         engagement. A board is not a motivator; its composition is.
       - The gap to the competitor BELOW you mattered 4 to 6 times more than
         the gap to the one above (0.275 SD vs 0.050 SD on active time).
         Distance to first place was negligible.
       - Only about 8% of players self-identify as competitive, and they are
         the only ones who respond the other way.

     So the ghost is framed as something CHASING you, not something to catch.
     The number is the same; the sentence around it is what does the work,
     because the motivating fact is that you have a lead you could lose. */
  if (hud.ghostWrap) {
    const on = !!S.ghost && S.mode !== 'dead' && !S.atTitle;
    hud.ghostWrap.classList.toggle('show', on);
    if (on) {
      const d = Math.round(S.ghostDelta);
      hud.ghostDelta.textContent = (d >= 0 ? '+' : '') + d + ' m';
      hud.ghostWrap.classList.toggle('behind', d < 0);
      if (hud.ghostLbl) {
        hud.ghostLbl.textContent = d >= 0
          ? (d < 40 ? 'CLOSING ON YOU' : 'YOUR LEAD')
          : 'CATCHING UP';
      }
      hud.ghostWrap.classList.toggle('urgent', d >= 0 && d < 40);
    }
  }

  hud.bar.style.transform = 'scaleX(' + clamp(S.M / 430, 0, 1) + ')';
  hud.bar.style.background = S.M < 90 ? '#E0553A' : S.redline ? '#F0A83C' : '#2FD3E2';
  if (hud.barGlow) hud.barGlow.style.opacity = S.redline ? '1' : (S.M < 90 ? '0.9' : '0.32');

  hud.mode.textContent = S.mode === 'fly' ? 'FLIGHT'
    : S.mode === 'gate' ? 'GATE'
    : S.mode === 'grade' ? (gradeAt(route, S.z) > 0 ? 'CLIMB' : 'DESCENT')
    : S.mode === 'dead' ? '—' : 'FLAT';

  hud.pedals.style.opacity = S.mode === 'grade' ? '1' : '0';
  hud.hint.textContent = S.mode === 'grade' ? 'LEFT / RIGHT  ·  brake · throttle'
    : S.mode === 'flat' ? 'SWIPE or ARROWS  ·  lane · jump' : '';

  // attitude indicator — Hill Climb never showed one, but on a two-pedal
  // mobile game it is the difference between a skill and a coin flip
  const showAtt = S.air && S.view === 'grade' && S.mode !== 'dead';
  hud.attitude.classList.toggle('show', showAtt);
  if (showAtt) {
    const d = Math.abs(S.landDiff);
    hud.attNeedle.style.transform = 'rotate(' + (-S.pitch * 57.3).toFixed(1) + 'deg)';
    hud.attGround.style.transform =
      'rotate(' + (-Math.atan(gradeAt(route, S.z + speed() * 0.25)) * 57.3).toFixed(1) + 'deg)';
    const st = d <= CFG.landClean ? 'good' : d <= CFG.landRough ? 'warn' : 'bad';
    hud.attitude.dataset.state = st;
    hud.attLbl.textContent = st === 'good' ? 'LEVEL' : st === 'warn' ? 'ADJUST' : 'ROLL OVER';
  }

  hud.boostWrap.classList.toggle('ready', S.boostReady);
  hud.boostWrap.classList.toggle('firing', S.boostT > 0);
  // the ring shows the charge while filling and the time left while firing
  const bp = S.boostT > 0 ? S.boostT / CFG.boostTime : S.boostMeter / 100;
  hud.boostWrap.style.setProperty('--p', clamp(bp, 0, 1).toFixed(3));
  hud.boostPct.textContent = S.boostT > 0 ? 'GO' : S.boostReady ? 'TAP' : Math.round(S.boostMeter) + '%';

  hud.redline.style.opacity = S.redline ? '1' : '0';
  // speed lines are peripheral optical flow, the strongest cybersickness
  // driver of the lot — so they scale with the motion slider too
  hud.speedlines.style.opacity =
    (clamp((speed() - 22) / 20, 0, 1) * 0.9 * motionScale()).toFixed(2);

  /* The chain, and what it is WORTH.

     Showing the multiplier alone was the old mistake: a number with no
     consequence attached is decoration. Showing the score you are currently
     carrying and would lose is what turns it into a decision — you cannot
     agonise over banking something whose value you cannot see. The bar is
     now the DISTANCE left before it fades, because that is what the decay
     actually runs on. */
  if (S.combo >= 3) {
    hud.combo.classList.add('show');
    hud.comboN.textContent = S.combo + '×';
    if (hud.comboWorth) hud.comboWorth.textContent =
      '+' + Math.round(S.chainVal * comboMul() * CFG.chainUnit);
    const left = 1 - clamp((S.z - S.chainZ) / chainDecayM(), 0, 1);
    hud.comboBar.style.transform = 'scaleX(' + left.toFixed(3) + ')';
    hud.combo.classList.toggle('fading', left < 0.3);
  } else hud.combo.classList.remove('show');

  /* The score rate. The whole redesign hangs on momentum being a multiplier,
     and a multiplier the player cannot see is one they cannot play with. */
  if (hud.rate) {
    const mm = momMul(), lm = 1 + S.line * CFG.lineBonus;
    hud.rate.innerHTML = '<b>×' + (mm * lm).toFixed(1) + '</b> <i>'
      + (S.line > 0.5 ? 'ON LINE' : 'RATE') + '</i>';
    hud.rate.classList.toggle('hot', mm * lm > 2.6);
  }
  if (hud.faults) {
    hud.faults.textContent = S.faults ? S.faults + ' FAULT' + (S.faults > 1 ? 'S' : '') : 'CLEAN';
    hud.faults.classList.toggle('dirty', S.faults > 0);
  }

  if (save.best > 0 && S.mode !== 'dead') {
    hud.ghost.style.opacity = S.z > save.best ? '0' : '1';
    hud.ghost.textContent = 'best ' + Math.round(save.best) + ' m';
  } else hud.ghost.style.opacity = '0';
}

/* ------------------------------------------------------------ audio */
const audio = (function () {
  let ctx = null, master = null, sfxBus = null, musicBus = null;
  let noiseBuf = null;

  const ensure = () => {
    if (!ctx) {
      try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { return null; }
      master = ctx.createGain(); master.gain.value = 1; master.connect(ctx.destination);
      sfxBus = ctx.createGain(); sfxBus.gain.value = 1; sfxBus.connect(master);
      musicBus = ctx.createGain(); musicBus.gain.value = 0; musicBus.connect(master);
      // one shared noise buffer for impacts — far better than a saw for crashes
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 1.2, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      music.init();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  // `delay` schedules on the audio clock rather than setTimeout, so a run of
  // notes (the bank arpeggio) keeps its spacing even when a frame runs long.
  // Explicit undefined check: 0 is a legitimate delay, not a missing one.
  const beep = (f, dur, type, gain, slide, delay) => {
    const c = ensure(); if (!c || !save.sound) return;
    const t0 = c.currentTime + (delay === undefined ? 0 : delay);
    const o = c.createOscillator(), g = c.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(f, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, slide), t0 + dur);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain || 0.05, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(sfxBus);
    o.start(t0); o.stop(t0 + dur + 0.02);
  };

  // noise burst through a sweeping filter — the honest way to do impacts
  const noise = (dur, from, to, gain, q) => {
    const c = ensure(); if (!c || !save.sound) return;
    const src = c.createBufferSource(); src.buffer = noiseBuf;
    const f = c.createBiquadFilter(); f.type = 'bandpass';
    f.frequency.setValueAtTime(from, c.currentTime);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, to), c.currentTime + dur);
    f.Q.value = q || 1.2;
    const g = c.createGain();
    g.gain.setValueAtTime(gain || 0.2, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    src.connect(f); f.connect(g); g.connect(sfxBus);
    src.start(); src.stop(c.currentTime + dur + 0.02);
  };

  const buzz = (ms) => {
    if (!save.haptics) return;
    try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* unsupported */ }
  };

  /* ---- engine: continuous, momentum-driven ---- */
  let eng = null;
  function engineStart() {
    const c = ensure(); if (!c || eng) return;
    const o1 = c.createOscillator(), o2 = c.createOscillator(), sub = c.createOscillator();
    const g = c.createGain(), f = c.createBiquadFilter();
    o1.type = 'sawtooth'; o2.type = 'square'; sub.type = 'sine';
    f.type = 'lowpass'; f.frequency.value = 900; f.Q.value = 3.2;
    g.gain.value = 0;
    o1.connect(f); o2.connect(f); sub.connect(f); f.connect(g); g.connect(sfxBus);
    o1.start(); o2.start(); sub.start();
    eng = { c, o1, o2, sub, g, f, muted: false };
  }
  const engine = {
    setWear(w) { if (eng) eng.wear = w; },
    set(m, throttle, air, redline) {
      if (!save.sound) { if (eng) eng.g.gain.value = 0; return; }
      engineStart();
      if (!eng || eng.muted) return;
      const t = eng.c.currentTime;
      // a worn engine sits lower and buzzes: you can hear the damage before
      // you look at the gauge
      const wear = eng.wear === undefined ? 1 : eng.wear;
      const base = (46 + m * 0.40 + (redline ? 26 : 0)) * (0.72 + wear * 0.28);
      eng.o1.frequency.setTargetAtTime(base, t, 0.06);
      eng.o2.frequency.setTargetAtTime(base * 1.995, t, 0.06);
      eng.sub.frequency.setTargetAtTime(base * 0.5, t, 0.08);
      eng.f.frequency.setTargetAtTime((520 + m * 2.4 + throttle * 700) * (0.5 + wear * 0.5), t, 0.08);
      const vol = air ? 0.006 : 0.010 + throttle * 0.017 + (redline ? 0.008 : 0);
      eng.g.gain.setTargetAtTime(vol, t, 0.05);
    },
    mute(on) {
      if (!eng || eng.muted === on) return;   // called per frame — only act on a change
      eng.muted = on;
      eng.g.gain.setTargetAtTime(on ? 0 : 0.012, eng.c.currentTime, 0.05);
    },
  };

  /* ---- music: a lookahead scheduler, layered by momentum ----
     Three layers that come in as the run intensifies, so the soundtrack tells
     you how well you are doing before the HUD does. Key and tempo move with
     the biome, and everything ducks inside a gate so the beat can breathe. */
  const KEYS = [
    { root: 55.00, bpm: 126 },   // valley  — A
    { root: 49.00, bpm: 132 },   // canyon  — G
    { root: 61.74, bpm: 118 },   // ridge   — B
  ];
  const PENT = [0, 3, 5, 7, 10, 12, 15];
  const semi = (n) => Math.pow(2, n / 12);

  const music = {
    on: false, step: 0, next: 0, timer: null,
    root: 55, bpm: 126, intensity: 0, duckT: 0,

    init() {
      if (this.timer) return;
      this.timer = setInterval(() => this.tick(), 25);
    },
    setBiome(i) {
      const k = KEYS[i] || KEYS[0];
      this.root = k.root; this.bpm = k.bpm;
    },
    setIntensity(v) { this.intensity = clamp(v, 0, 1); },
    duck(on) { this.duckT = on ? 1 : 0; },
    start() { this.on = true; },
    stop() { this.on = false; },

    tick() {
      if (!ctx || !musicBus) return;
      const want = (this.on && save.music && !S.paused) ? (this.duckT ? 0.10 : 0.42) : 0;
      musicBus.gain.setTargetAtTime(want, ctx.currentTime, 0.25);
      if (!this.on || !save.music) return;
      const stepDur = 60 / this.bpm / 4;
      if (this.next < ctx.currentTime) this.next = ctx.currentTime + 0.05;
      while (this.next < ctx.currentTime + 0.12) {
        this.schedule(this.step, this.next);
        this.next += stepDur;
        this.step++;
      }
    },

    note(freq, at, dur, type, gain, filt) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(gain, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      if (filt) {
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass'; f.frequency.value = filt; f.Q.value = 1.1;
        o.connect(f); f.connect(g);
      } else o.connect(g);
      g.connect(musicBus);
      o.start(at); o.stop(at + dur + 0.03);
    },

    schedule(i, at) {
      const b = i % 16, bar = Math.floor(i / 16);
      const I = this.intensity;

      // kick — always there, the pulse of the run
      if (b === 0 || b === 6 || b === 10) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(120, at);
        o.frequency.exponentialRampToValueAtTime(42, at + 0.09);
        g.gain.setValueAtTime(0.5, at);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
        o.connect(g); g.connect(musicBus);
        o.start(at); o.stop(at + 0.2);
      }

      // bass — enters immediately, walks the pentatonic
      if (b % 2 === 0) {
        const deg = PENT[(bar * 2 + (b >> 2)) % PENT.length];
        this.note(this.root * semi(deg), at, 0.16, 'sawtooth', 0.16, 420);
      }

      // hat — from a third intensity, gives the sense of speed
      if (I > 0.30 && b % 2 === 1) {
        const src = ctx.createBufferSource(); src.buffer = noiseBuf;
        const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7200;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.045 * I, at);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
        src.connect(f); f.connect(g); g.connect(musicBus);
        src.start(at); src.stop(at + 0.07);
      }

      // arp — the "you are doing well" layer
      if (I > 0.52 && b % 2 === 0) {
        const deg = PENT[(i + bar) % PENT.length];
        this.note(this.root * 4 * semi(deg), at, 0.12, 'square', 0.05 * I, 2400);
      }

      // pad — only at full tilt
      if (I > 0.78 && b === 0) {
        this.note(this.root * 2, at, 1.6, 'triangle', 0.05, 1200);
        this.note(this.root * 2 * semi(7), at, 1.6, 'triangle', 0.038, 1200);
      }
    },
  };

  /* ---- the chain ladder ----
     The old chime was 660 * 1.16^n on every fifth link: an exponential curve
     that belongs to no scale, so it clashed with the music bed, and it was
     silent for four links in five, so the player could not HEAR the chain
     growing — the one thing the whole score system is built on.

     Now every link from the second plays the next degree of the biome's own
     pentatonic scale, an octave and a half above the bass. Pentatonic notes
     never clash with each other or with the bed, so a long chain is a melody
     that climbs, and a break is the melody falling over.

     `log` records what was played even with sound off. A check cannot listen;
     it can read this. */
  const LADDER_MAX = 13;
  const LADDER_DEG = [0, 3, 5, 7, 10];
  const log = [];
  const rec = (e) => { log.push(e); if (log.length > 48) log.shift(); return e; };
  const ladderFreq = (n) => {
    /* PENT above is a seven-entry table that runs past the octave (12, 15) for
       the arp. Indexing an octave off it dropped the pitch from 15 to 12 at
       the eighth link and the melody stepped BACK; found by the rising-pitch
       check. The ladder needs a table that repeats every octave. */
    const i = clamp(n - 1, 0, LADDER_MAX);
    return music.root * 4 * semi(LADDER_DEG[i % 5] + 12 * Math.floor(i / 5));
  };
  const linkNote = (n) => {
    const f = ladderFreq(n);
    rec({ k: 'link', n, f });
    beep(f, 0.16, 'triangle', 0.028 + Math.min(n, 10) * 0.002);
  };
  // Banking is the payout, so it is the one sound that scales with the stake:
  // a count-up along the same ladder the chain climbed, then a top note. A
  // 3-chain and a 20-chain must not sound alike.
  const bankNote = (links) => {
    const notes = Math.min(links, 8);
    for (let j = 0; j < notes; j++) beep(ladderFreq(j + 1), 0.13, 'triangle', 0.04, 0, j * 0.05);
    const top = notes * 0.05 + 0.02;
    beep(ladderFreq(notes + 3), 0.55, 'triangle', 0.06 + Math.min(links, 20) * 0.002, 0, top);
    if (links >= 8) beep(music.root * 2, 0.7, 'sine', 0.07, 0, top);
    buzz(Math.min(60, 20 + links * 3));
    rec({ k: 'bank', links, notes });
  };
  // Losing it is a different character from banking, not a smaller version:
  // the last note of the ladder falls away instead of resolving.
  const deflateNote = (links) => {
    const f = ladderFreq(links);
    beep(f, 0.34, 'triangle', 0.05, f * 0.5);
    beep(f * 0.75, 0.42, 'sawtooth', 0.028, f * 0.28, 0.09);
    rec({ k: 'deflate', links });
  };

  // The crest kiss is the signature skill, so it gets its own sound rather than
  // borrowing the chain's: a bright two-note sparkle, an octave above the
  // ladder, climbing with the kiss streak (separate from the chain count).
  const kissNote = (n) => {
    const f = ladderFreq(Math.min(9, 3 + n * 2)) * 2;
    beep(f, 0.22, 'sine', 0.05);
    beep(f * 1.5, 0.3, 'sine', 0.04, 0, 0.06);
    buzz(24);
    rec({ k: 'kiss', n, f });
  };

  // A backgrounded game must be silent and idle. ensure() already resumes a
  // suspended context on the next input, so resume() is only for the moment
  // the page becomes visible again.
  const suspend = () => { if (ctx && ctx.state === 'running') ctx.suspend(); };
  const resume = () => { if (ctx && ctx.state === 'suspended' && save.sound) ctx.resume(); };

  return {
    suspend, resume,
    ensure, engine, music, buzz, log, kiss: kissNote, ladderFreq, link: linkNote, bank: bankNote, deflate: deflateNote,
    tone: (k) => { beep(k === 'flat' ? 523 : 392, 0.15, 'sine', 0.045);
                   setTimeout(() => beep(k === 'flat' ? 784 : 587, 0.2, 'sine', 0.045), 145); },
    chime: (n) => beep(660 * Math.pow(1.16, Math.min(n - 1, 6)), 0.26, 'triangle', 0.055),
    coin: (n) => beep(880 + Math.min(6, n) * 60, 0.09, 'square', 0.026),
    whoosh: () => { noise(0.3, 400, 2600, 0.14, 0.8); buzz(18); },
    // the rockfall telegraph — its length is the time you have, so the ear
    // and the eye agree about when the thing lands
    whistle: (dur) => {
      const c = ensure(); if (!c || !save.sound) return;
      const d = dur || CFG.fallWarn;
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(1500, c.currentTime);
      o.frequency.exponentialRampToValueAtTime(280, c.currentTime + d);
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.linearRampToValueAtTime(0.05, c.currentTime + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + d);
      o.connect(g); g.connect(sfxBus);
      o.start(); o.stop(c.currentTime + d + 0.05);
      buzz(30);
    },
    // `g` scales the weight. breakChain always passed 0.5 and thud ignored it,
    // so a lost chain hit as hard as a crash.
    thud: (g) => {
      const k = g === undefined ? 1 : g;
      noise(0.35, 900, 70, 0.34 * k, 0.7); beep(64, 0.28, 'sine', 0.10 * k, 38); buzz(45 * k);
    },
    // two short falling tones: a warning that is unmistakably mechanical
    alarm: () => { beep(880, 0.16, 'square', 0.04, 500);
                   setTimeout(() => beep(760, 0.22, 'square', 0.04, 380), 165); buzz([30, 60, 30]); },
    // the engine letting go: a long grinding fall, then nothing
    seize: () => {
      noise(1.5, 700, 60, 0.30, 1.4);
      beep(150, 1.3, 'sawtooth', 0.09, 34);
      setTimeout(() => noise(0.5, 260, 40, 0.22, 2.0), 420);
      buzz([90, 50, 140, 60, 220]);
    },
    crash: () => { noise(0.55, 2600, 90, 0.42, 0.5); beep(76, 0.45, 'sine', 0.11, 34); buzz([40, 30, 70]); },
  };
})();

/* ------------------------------------------------------------ world build */
function disposeGroup(g) {
  if (!g) return;
  g.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) m.dispose();
    }
  });
}

/* Momentum a validator-entry player carries at a point inside a segment.
   Same integration as simulateClimb, stopped at z rather than at the end —
   the two must never disagree, so they share every constant. */
function momentumAt(route, seg, targetZ, entryM) {
  let M = entryM, z = seg.z0 - 6;
  const dt = 1 / 60;
  let guard = 0;
  while (z < targetZ && guard++ < 200000) {
    const g = gradeAt(route, z), vRaw = M / CFG.speedK;
    let dM = CFG.engine * (g > 0.005 ? CFG.climbEngine : 1);
    dM -= CFG.gravK * Math.sin(Math.atan(g));
    dM -= CFG.dragK * vRaw * vRaw;
    M += dM * dt;
    z += clamp(vRaw, CFG.vMin, CFG.vMax) * dt;
  }
  return M;
}

/* The side-view hazards are only interesting if they arrive one at a time and
   if the one that gates on momentum gates on a number the player can actually
   reach. Both of those are build-time facts, not runtime hopes. */
function validateHazards(route, gc, crests) {
  const launches = [].concat(
    gc.chasms.map((c) => kickerZ(c)),
    gc.ramps.map((r) => r.z),
    crests);
  const clearOf = (z, list, d) => list.every((x) => Math.abs(x - z) > d);
  let dropped = 0;

  // an overhang on top of a launch is an unavoidable death — you are already
  // in the air when you can first see it
  const keepA = gc.arches.filter((a) => clearOf(a.z, launches, 45));
  dropped += gc.arches.length - keepA.length;
  gc.arches.length = 0; for (const a of keepA) gc.arches.push(a);

  // a rockfall you meet mid-flight is the same problem, and two overlapping
  // telegraphs read as one
  const keepF = [];
  for (const f of gc.fallers) {
    if (!clearOf(f.z, launches, 35)) { dropped++; continue; }
    if (!clearOf(f.z, keepF.map((x) => x.z), 70)) { dropped++; continue; }
    keepF.push(f);
  }
  gc.fallers.length = 0; for (const f of keepF) gc.fallers.push(f);

  // walls: keep them off the launches, then set the threshold from what a
  // validator-entry run actually carries to that point — 72% of it, so a
  // clean climb smashes through and a fumbled one does not
  const keepW = [];
  for (const w of gc.walls) {
    if (!clearOf(w.z, launches, 40)) { dropped++; continue; }
    const seg = segAt(route, w.z);
    const M = momentumAt(route, seg, w.z, VALIDATOR_ENTRY);
    w.need = Math.max(90, Math.round(M * 0.72 / 10) * 10);
    keepW.push(w);
  }
  gc.walls.length = 0; for (const w of keepW) gc.walls.push(w);

  // A rock in the run-up to a kicker steals ~50 momentum, and the chasm
  // validator sized that gap assuming you arrive with all of it. So the
  // approach to every launch is swept clear — otherwise the guarantee is a lie.
  const keepR = gc.rocks.filter((r) =>
    !launches.some((x) => r.z < x + 2 && r.z > x - 42));
  dropped += gc.rocks.length - keepR.length;
  gc.rocks.length = 0; for (const r of keepR) gc.rocks.push(r);
  return dropped;
}

/* A pickup you cannot reach is worse than no pickup: the player sees the
   reward, takes the lane, and dies to something that was never a choice.
   Move the pod to a lane whose approach is clear, or drop it. */
function validatePickups(fc, lanesAt) {
  let moved = 0;
  const keep = [];
  for (const j of fc.jets.concat(fc.fixes)) {
    const n = lanesAt(j.z);
    // a drifter's `lane` is only where it started — it sweeps every lane
    // between `from` and `to`, so all of them count as blocked
    const covers = (o, lane) => o.kind === 'drifter'
      ? lane >= Math.min(o.from, o.to) && lane <= Math.max(o.from, o.to)
      : o.lane === lane;
    const blocked = (lane) => fc.obs.some((o) =>
      covers(o, lane) && o.z > j.z - 34 && o.z < j.z + 4);
    if (!blocked(j.lane)) { keep.push(j); continue; }
    let free = -1;
    for (let l = 0; l < n; l++) if (!blocked(l)) { free = l; break; }
    if (free < 0) continue;                       // nowhere fair to put it
    j.lane = free; moved++;
    keep.push(j);
  }
  const kept = new Set(keep);
  fc.jets = fc.jets.filter((j) => kept.has(j));
  fc.fixes = fc.fixes.filter((j) => kept.has(j));
  return moved;
}

function buildWorld(routeId, rulesId) {
  // the ruleset is fixed for the lifetime of this world. Everything about the
  // spacing is derived from it, so changing rules mid-run would leave the
  // player driving a track that was measured for a different game.
  genRules = rulesById(rulesId || save.rules || 'survival');
  const spec = routeById(routeId);
  route = buildRoute(spec.seed, spec.order);
  const climbRes = validateClimbs(route);
  crests = findCrests(route);
  flatContent = buildFlatContent(route);
  gradeContent = buildGradeContent(route, crests);
  flyContent = buildFlyContent(route);
  const narrowed = validateChasms(route, gradeContent.chasms);
  gradeContent.ramps = gradeContent.ramps.filter((r) =>
    gradeContent.chasms.every((c) => Math.abs(kickerZ(c) - r.z) > 55));
  const crowded = validateHazards(route, gradeContent, crests);
  const podsMoved = validatePickups(flatContent, (z) => segAt(route, z).lanes);
  const sight = validateSightRule(flatContent.obs);
  const traps = validateReach(route, flatContent.obs);
  validation = { rules: genRules.id, ramp: +rampAt(route.length).toFixed(2),
    softened: climbRes.softened, rejected: climbRes.rejected,
    chasmsNarrowed: narrowed, hazardsDropped: crowded, podsMoved,
    sightViolations: sight, deathTraps: traps };

  const asphalt = noiseTexture(256, 168, 46, 26);

  worldGroup = new THREE.Group();
  const terGeo = buildTerrainGeometry();
  const terMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 1.0, metalness: 0.0, flatShading: true });
  terrainFar = new THREE.Mesh(terGeo.far, terMat);
  terrainNear = new THREE.Mesh(terGeo.near, terMat);
  terrainFar.receiveShadow = terrainNear.receiveShadow = true;
  worldGroup.add(terrainFar); worldGroup.add(terrainNear);
  worldGroup.add(buildDistantRidges());
  earthWall = buildEarthWall(); worldGroup.add(earthWall);
  const road = new THREE.Mesh(buildRoadGeometry(), new THREE.MeshStandardMaterial({
    vertexColors: true, map: asphalt, roughnessMap: asphalt, roughness: 0.92, metalness: 0.02 }));
  road.receiveShadow = true;
  worldGroup.add(road);
  worldGroup.add(buildLaneMarkings());
  worldGroup.add(buildFastLine());
  const sh = buildShoulders();
  rails = new THREE.Group(); rails.add(sh.near); rails.add(sh.far);
  worldGroup.add(rails);
  worldGroup.add(buildGates());
  worldGroup.add(buildStatics());
  worldGroup.add(buildDynamics());
  worldGroup.add(buildGradeMeshes());
  coinMesh = buildCoins(); worldGroup.add(coinMesh);
  worldGroup.add(buildJetPickups());
  worldGroup.add(buildFixPickups());
  scene.add(worldGroup);
  buildDressing();
}

// tear down and regenerate the current route's world, without touching the
// run — the daily needs this because it picks the route before it starts
function rebuildRoute() {
  scene.remove(worldGroup);
  disposeGroup(worldGroup);
  dressChunks.length = 0;
  nearOccluders.length = 0;
  buildWorld(save.route, save.rules);
}

/* Switching ruleset REBUILDS THE WORLD. It has to: Rush Hour's obstacle
   spacing is derived from a speed Survival Drive never reaches, so the two
   modes are not the same track with different rules on top — they are
   different tracks. */
function switchRules(id) {
  if (save.rules === id) return false;
  if (id === 'rush' && !unlocked('modes')) return false;
  save.rules = id;
  const hasCond = rulesById(id).condition;
  if (save.missions && save.missions.some((m) => {
    const d = missionDef(m.id);
    return d && !hasCond && ['clean', 'fix'].indexOf(d.metric) >= 0;
  })) save.missions = rollMissions(save.level, Math.random);
  writeSave();
  rebuildRoute();
  S.rules = id;
  resetRun();
  banner(rulesById(id).name, 'good');
  return true;
}

function switchRoute(id) {
  if (save.route === id) return;
  save.route = id; writeSave();
  rebuildRoute();
  resetRun();
  banner(routeById(id).name, 'good');
}

/* ------------------------------------------------------------ boot */
let envMaps = [];
const perf = { samples: [], level: 2, levelMax: 2, checked: 0,
  hz: 60, scale: 1, dpr: 1, cool: 0 };

function init() {
  const canvas = document.getElementById('gl');
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  } catch (e) {
    // the splash sits above everything; left up it would hide the very message
    // that explains why the game did not start
    const sp = document.getElementById('splash'); if (sp) sp.remove();
    document.getElementById('nogl').style.display = 'flex';
    return;
  }

  loadSave();
  document.body.classList.toggle('dev', /[?&]dev=1/.test(location.search));

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xC8DCE2, 120, 460);
  camera = new THREE.PerspectiveCamera(60, 1, 0.5, 1400);

  skyMesh = makeSky();
  skyMesh.scale.setScalar(900);
  scene.add(skyMesh);
  applyBiomeToSky(BIOMES[0], skyMat.uniforms);
  try { envMaps = buildEnvMaps(); scene.environment = envMaps[0]; scene.environmentIntensity = 0.6; }
  catch (e) { envMaps = []; }

  hemiLight = new THREE.HemisphereLight(0xA8C8DE, 0x46543C, 0.55);
  scene.add(hemiLight);
  sunLight = new THREE.DirectionalLight(0xFFF4DC, 2.6);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -52;
  sunLight.shadow.camera.right = 52;
  sunLight.shadow.camera.top = 52;
  sunLight.shadow.camera.bottom = -52;
  sunLight.shadow.camera.near = 8;
  sunLight.shadow.camera.far = 220;
  sunLight.shadow.bias = -0.0012;
  sunLight.shadow.normalBias = 0.035;
  scene.add(sunLight);
  scene.add(sunLight.target);

  buildWorld(save.route, save.rules);
  carGroup = buildCar();
  jetRig = buildJetRig(); carGroup.add(jetRig);
  scene.add(carGroup);
  scene.add(carShadow);

  const dustSprite = softSprite('rgba(255,252,240,0.9)', 'rgba(220,212,192,0.35)');
  const sparkSprite = softSprite('rgba(255,240,200,1)', 'rgba(255,170,60,0.5)');
  dust = makeParticles(260, 1.0, 0xE8E0CE, 0.30, dustSprite);
  // engine smoke: slow, dark, rises. Deliberately a different SHAPE of
  // particle from dust so a glance tells you which one you are looking at
  // small, dark and short-lived. Big soft puffs drift into a chase camera
  // 12 m behind the car and read as fog over the whole screen rather than as
  // an engine in trouble.
  smoke = makeParticles(180, 1.05, 0x14161A, 0.62, softSprite('rgba(46,46,52,0.98)', 'rgba(16,16,20,0.30)'));
  smoke.grav = -2.2; smoke.drag = 2.2;
  sparks = makeParticles(140, 0.7, 0xFFD27A, 1.0, sparkSprite);
  coinBurst = makeParticles(200, 0.8, 0xF5C445, 0.95, sparkSprite);
  scene.add(dust.pts); scene.add(sparks.pts); scene.add(coinBurst.pts); scene.add(smoke.pts);
  ghostCar = buildGhostCar(); scene.add(ghostCar);
  glider = buildGlider(); carGroup.add(glider);
  restRig = buildRestRig(); scene.add(restRig);
  storeRig = buildStore(); scene.add(storeRig);
  storeGoods = buildStoreGoods(storeRig);
  beamRig = buildBeamRig(); scene.add(beamRig);

  initPost();

  const id = (x) => document.getElementById(x);
  hud = {
    mom: id('mom'), dist: id('dist'), spd: id('spd'), coins: id('coins'),
    lanes: id('lanes'), mode: id('modeLbl'), bar: id('bar'), barGlow: id('barGlow'),
    card: id('card'), cardName: id('cardName'), cardSub: id('cardSub'),
    cardM: id('cardM'), cardExtra: id('cardExtra'),
    pops: id('pops'), banner: id('banner'),
    dead: id('dead'), deadReason: id('deadReason'), deadStats: id('deadStats'), deadBest: id('deadBest'),
    pedals: id('pedals'), hint: id('hint'), redline: id('redline'),
    speedlines: id('speedlines'), combo: id('combo'), comboN: id('comboN'), comboBar: id('comboBar'),
    chase: id('chase'), best: id('best'), bank: id('bank'), runs: id('runs'), ghost: id('ghost'), skill: id('skill'),
    attitude: id('attitude'), attNeedle: id('attNeedle'), attGround: id('attGround'), attLbl: id('attLbl'),
    boostWrap: id('boostWrap'), boostPct: id('boostPct'), boostLbl: id('boostLbl'),
    momWrap: id('momWrap'), condBar: id('condBar'), condPct: id('condPct'), dmgFlash: id('dmgFlash'),
    jet: id('jet'), jetBar: id('jetBar'),
    fx: id('fxBtn'),
    missions: id('missions'), lvl: id('lvl'), score: id('score'),
    rate: id('rate'), faults: id('faults'), comboWorth: id('comboWorth'),
    unlock: id('unlock'), unlockTitle: id('unlockTitle'), unlockBody: id('unlockBody'),
    shareBtn: id('shareBtn'),
    ratingN: id('ratingN'), ratingLbl: id('ratingLbl'), ratingCard: id('ratingCard'),
    tut: id('tut'), tutText: id('tutText'),
    verb: id('verbStrip'), verbIcon: id('verbIcon'), verbWord: id('verbWord'),
    pause: id('pause'), garage: id('garage'), garageList: id('garageList'), garageCoins: id('garageCoins'), mapList: id('mapList'),
    deadScore: id('deadScore'), deadNext: id('deadNext'), reviveBtn: id('reviveBtn'), deadGo: id('deadGo'),
    title: id('title'), tBest: id('tBest'), tScore: id('tScore'), tCoins: id('tCoins'), tRoute: id('tRoute'),
    dailyCard: id('dailyCard'), dailyName: id('dailyName'), dailyState: id('dailyState'),
    dailyBlurb: id('dailyBlurb'), dailyMeta: id('dailyMeta'), dailyBtn: id('dailyBtn'),
    ghostWrap: id('ghostWrap'), ghostDelta: id('ghostDelta'), ghostLbl: id('ghostLbl'),
    motion: id('motion'), motionVal: id('motionVal'),
    gearBar: id('gearBar'), dealRow: id('dealRow'),
    rest: id('rest'), restList: id('restList'), restCoins: id('restCoins'), shelf: id('shelf'),
    restNeglect: id('restNeglect'),
    rampBar: id('rampBar'), rampVal: id('rampVal'),
    flyWrap: id('flyWrap'), flyAltBar: id('flyAltBar'),
    flyTimeBar: id('flyTimeBar'), flyRings: id('flyRings'), flyHint: id('flyHint'),
    bestSurvival: id('bestSurvival'), bestRush: id('bestRush'),
  };

  document.querySelectorAll('[data-gate]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      CFG.gateDur = parseFloat(b.dataset.gate);
      document.querySelectorAll('[data-gate]').forEach((x) => x.classList.toggle('on', x === b));
      audio.ensure();
    });
  });
  document.querySelectorAll('[data-tog]').forEach((b) => {
    b.addEventListener('click', (e) => { e.stopPropagation(); audio.ensure(); toggleSetting(b.dataset.tog); });
  });
  document.querySelectorAll('.mode').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation(); audio.ensure();
      if (switchRules(b.dataset.rules)) { showTitle(true); audio.chime(4); }
      paintModes();
    });
  });
  id('playBtn').addEventListener('click', (e) => {
    e.stopPropagation(); audio.ensure(); S.daily = null; resetRun();
  });
  if (hud.shareBtn) hud.shareBtn.addEventListener('click', (e) => {
    e.stopPropagation(); audio.ensure(); doShare();
  });
  hud.dailyBtn.addEventListener('click', (e) => {
    e.stopPropagation(); audio.ensure(); startDaily();
  });
  document.querySelectorAll('#shopTabs button').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation(); shopTab = b.dataset.tab; paintGarage(); audio.chime(3);
    });
  });
  hud.motion.addEventListener('input', () => {
    save.motion = parseInt(hud.motion.value, 10);
    hud.motionVal.textContent = save.motion + '%';
    writeSave();
  });
  id('titleGarage').addEventListener('click', (e) => { e.stopPropagation(); audio.ensure(); openGarage(true); });
  id('quitBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    togglePause(false);              // before quitRun: togglePause ignores a dead run
    const earned = quitRun();
    showTitle(true);
    if (earned) setTimeout(() => banner('RUN SAVED  +' + earned + ' \u25C6', 'good'), 500);
  });
  id('restart').addEventListener('click', (e) => { e.stopPropagation(); resetRun(); });
  id('pauseBtn').addEventListener('click', (e) => { e.stopPropagation(); audio.ensure(); togglePause(); });
  id('resumeBtn').addEventListener('click', (e) => { e.stopPropagation(); togglePause(false); });
  id('garageBtn').addEventListener('click', (e) => { e.stopPropagation(); audio.ensure(); openGarage(true); });
  id('garageClose').addEventListener('click', (e) => { e.stopPropagation(); openGarage(false); });
  id('restGo').addEventListener('click', (e) => {
    e.stopPropagation();
    // "skipped" means you bought nothing, not that you left — leaving is the
    // only way out, and charging neglect for that would be a trap
    leaveRest(S.coins === S._restCoins0);
  });
  id('deadGarage').addEventListener('click', (e) => { e.stopPropagation(); openGarage(true); });
  id('deadRetry').addEventListener('click', (e) => { e.stopPropagation(); openGarage(false); resetRun(); });
  hud.reviveBtn.addEventListener('click', (e) => { e.stopPropagation(); doRevive(); });
  hud.boostWrap.addEventListener('click', (e) => { e.stopPropagation(); audio.ensure(); fireBoost(); });
  hud.boostWrap.addEventListener('touchstart', (e) => { e.stopPropagation(); audio.ensure(); fireBoost(); }, { passive: true });
  hud.fx.addEventListener('click', (e) => {
    e.stopPropagation();
    perf.level = (perf.level + 2) % 3;
    perf.manual = true;
    applyQuality();
  });

  bindInput(document.body);
  resize();
  window.addEventListener('resize', resize);
  blendBiome(1);
  resetRun();
  showTitle(true);
  startPlatform();
  const recovered = recoverCheckpoint();
  if (recovered) setTimeout(() => banner('RECOVERED  +' + recovered + ' \u25C6 from your last run', 'good'), 1400);
  applyQuality();

  /* ---------------------------------------------------------------- loop
     A FIXED-STEP simulation with a variable-rate render on top.

     This game is going onto Android phones whose panels run at 60, 90 or
     120 Hz — and the rate changes mid-session as the system throttles for
     heat or battery. If the simulation just consumed whatever `dt` the frame
     handed it, the game would not merely run faster or slower; it would be a
     DIFFERENT GAME on each panel. Per-frame particle spawns would double.
     Discrete collision tests would start tunnelling at 30 Hz. Every damping
     constant would need a different value per device.

     So gameplay always advances in exact 1/120 s ticks and the renderer draws
     whenever it can. At 120 Hz that is one tick per frame, at 60 Hz two, at
     30 Hz four — the same amount of simulated time per wall-clock second on
     every device. `MAX_STEPS` stops the classic spiral of death, where a slow
     frame demands more steps, which makes the next frame slower still. */
  const FIXED_DT = 1 / 120;
  const MAX_STEPS = 6;
  const MAX_FRAME = 0.25;              // tab restore, GC pause, thermal stall
  let acc = 0;
  let last = performance.now();

  // the panel's real rate, measured — there is no API that reports it, and
  // asking for 120 Hz is not the same as getting it
  const HZ_STEPS = [30, 48, 60, 72, 90, 120, 144, 165];
  let hzSamples = [];
  function sampleHz(ms) {
    if (ms <= 0 || ms > 100) return;
    hzSamples.push(ms);
    if (hzSamples.length < 90) return;
    hzSamples.sort((a, b) => a - b);
    const hz = 1000 / hzSamples[hzSamples.length >> 1];
    hzSamples.length = 0;
    perf.hz = HZ_STEPS.reduce((a, b) => (Math.abs(b - hz) < Math.abs(a - hz) ? b : a));
  }

  // a returning tab hands us one enormous dt; drop it rather than simulating
  // several seconds of unattended driving in a single frame
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { last = performance.now(); acc = 0; hzSamples.length = 0; }
  });

  /* The loop must never end on an exception. frame() used to requeue itself as
     its LAST line, so any throw (a bad frame on one odd device) skipped the
     requeue and the game froze for good with no message. The requeue now lives
     in a wrapper that always runs, and repeated failures put up the recovery
     card instead of a frozen screen. */
  let frameErrs = [];
  let splashUp = true;
  function onFrameError(e) {
    const t = performance.now();
    frameErrs.push(t);
    frameErrs = frameErrs.filter((x) => t - x < 5000);
    if (frameErrs.length === 1) console.error('frame error', e);
    if (frameErrs.length >= 3) showRecovery('Something went wrong. Your progress is saved.');
  }
  function frame(now) {
    try {
      frameBody(now);
      if (splashUp) { splashUp = false; hideSplash(); }
    } catch (e) { onFrameError(e); }
    requestAnimationFrame(frame);
  }
  function frameBody(now) {
    const frameMs = now - last;
    let dt = frameMs / 1000;
    last = now;
    if (dt > MAX_FRAME) dt = MAX_FRAME;
    sampleHz(frameMs);

    acc += dt;
    let steps = 0;
    while (acc >= FIXED_DT && steps < MAX_STEPS) {
      update(FIXED_DT);
      acc -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_STEPS) acc = 0;    // we are behind: drop the backlog

    // presentation runs on the real frame time — the camera should be as
    // smooth as the panel allows, not quantised to the simulation tick
    updateCamera(dt);
    updatePops(dt);
    updateDressing(S.z);
    updateFastLine(dt);
    if (ghostCar) {
      const live = !!S.ghost && S.mode !== 'dead' && !S.atTitle && !S.paused;
      // only draw it while it is actually in view — a marker 400 m behind you
      // is noise, and one you cannot see cannot be raced
      const dz = S.ghostZ - S.z;
      ghostCar.visible = live && dz > -14 && dz < 190;
      if (ghostCar.visible) {
        ghostCar.position.set(0, heightAt(route, S.ghostZ) + 0.02, S.ghostZ);
      }
    }
    dust.update(dt); sparks.update(dt); coinBurst.update(dt); smoke.update(dt);
    if (S.mode === 'rest' && S.restPhase === 'store') paintShelf();
    paintHud();
    if (audio.engine) audio.engine.mute(S.paused || S.atTitle || !save.sound);
    if (!S.paused && !S.atTitle && S.mode !== 'dead') {
      audio.engine.setWear(condK());
      audio.engine.set(S.M, S.mode === 'grade' ? S.throttle : 0.55, S.air, S.redline);
      // the soundtrack layers up as the run goes well — you hear your form
      // before you read it
      audio.music.setIntensity(clamp((S.M - 150) / 320, 0, 1) * 0.7
        + clamp(S.combo / 12, 0, 1) * 0.3);
      audio.music.duck(S.mode === 'gate');
    }
    blendBiome(damp(1.1, dt));

    skyMat.uniforms.uTime.value = now * 0.001;
    post.matComp.uniforms.uTime.value = now * 0.001;
    post.matComp.uniforms.uAberr.value =
      clamp((speed() - 26) / 40, 0, 1) * 0.0032 + (S.redline ? 0.0022 : 0);
    S.flashAmt = Math.max(0, S.flashAmt - dt * 2.2);

    renderPost(S.flashAmt, S.flashCol);
    autoQuality(frameMs);
  }
  requestAnimationFrame(frame);

  /* ---- resilience ---- */
  function hideSplash() {
    const el = document.getElementById('splash');
    if (!el) return;
    el.classList.add('gone');
    setTimeout(() => el.remove(), 500);
  }
  let recovering = false;
  function showRecovery(msg) {
    if (recovering) return;
    recovering = true;
    checkpointRun();
    const box = document.getElementById('glLost');
    if (!box) { location.reload(); return; }
    document.getElementById('glLostMsg').textContent = msg;
    box.classList.add('show');
    document.getElementById('glLostBtn').onclick = () => location.reload();
  }
  // Android drops the GL context under memory pressure or after long
  // backgrounding. Without this the canvas simply goes black. preventDefault
  // is what lets the browser deliver a restore event at all.
  const glCanvas = document.getElementById('gl');
  glCanvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    showRecovery('Graphics were interrupted. Your progress is saved.');
  });
  window.addEventListener('unhandledrejection', (e) => console.error('unhandled', e.reason));

  /* Backgrounding. The native host calls hdPause from onPause, but the web
     side must not depend on that: a hidden page pauses itself, checkpoints the
     run, and suspends audio (the engine oscillator kept running, and music sat
     at 10% under the pause menu). Coming back resumes audio only; the player
     resumes the run themselves from the pause menu. */
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (!S.atTitle && S.mode !== 'dead') { togglePause(true); checkpointRun(); }
      audio.suspend();
      if (cloud) cloud.flush();          // the process may not survive being hidden
    } else {
      audio.resume();
      clearCheckpoint();
      if (cloud && S.atTitle) cloud.pull(false);   // rate-limited inside
    }
  });
  window.addEventListener('pagehide', () => { if (!S.atTitle && S.mode !== 'dead') checkpointRun(); });

  /* ---- the native shell's hooks ----
     The Android host calls these instead of navigating. A hardware Back that
     closes the app mid-run is the single most complained-about thing in
     WebView games, and pausing the game is almost always what the player
     meant. `hdPause` also gives the Activity something to call from
     onPause(), so a backgrounded game is not silently burning battery. */
  window.hdBack = function () {
    if (hud.garage.classList.contains('show')) { openGarage(false); return true; }
    if (S.atTitle) return false;                    // let the host close the app
    if (S.mode === 'dead') { openGarage(false); showTitle(true); return true; }
    if (!S.paused) { togglePause(true); return true; }
    quitRun(); showTitle(true); return true;        // paused -> menu (run saved) -> (next) exit
  };
  window.hdPause = function () { if (!S.atTitle && S.mode !== 'dead') togglePause(true); };
  window.hdInfo = function () {
    return { hz: perf.hz, dpr: +perf.dpr.toFixed(2), scale: +perf.scale.toFixed(2),
      level: perf.level, calls: renderer.info.render.calls,
      tris: renderer.info.render.triangles, mode: S.mode, cond: Math.round(S.cond) };
  };

  window.__hd = { S, CFG, PATTERNS, BIOMES,
    resetRun, simulateClimb, validateSightRule, maxFlatSpeedAt,
    camera, carGroup, save, perf, post, setBiome, blendBiome, THREE, fireBoost, addBoost,
    skillOf, speedScale, recordRun,
    ROUTES, switchRoute, buildWorld,
    VEHICLES, MISSION_POOL, applyVehicle, doRevive, canRevive, togglePause, runScore, rollMissions,
    showTitle, toggleSetting, momentumAt, validateHazards, validatePickups, laneX,
    UP_TRACKS, BOOST_TIERS, GEAR, upLevel, upCost, gearCount, useGear, dealOfDay,
    dealPrice, isDeal, paintGarage, paintGear, vaporise, mortarTargets,
    startFlight, endFlight, makeFlyRoute, buildFlyContent, tierFor, segAt,
    retryLock, restSkip, die, enterRest, leaveRest, buyRest, REST_ITEMS, restItem, usePasscode, halfWidthAt,
    enterStore, leaveStore, STORE_SPOTS, paintShelf,
    get storeRigRef() { return storeRig; }, get storeGoodsRef() { return storeGoods; },
    get sceneFogRef() { return scene.fog; },
    get restRigRef() { return restRig; },
    neglectLane, neglectArmour, NEGLECT_MAX,
    RULES, rulesById, switchRules, rampAt, jumpArcAt, laneMovePenalty, sightGap,
    barGap, validateReach, clusterObstacles, freeLanes,
    dailyPlan, dailyState, startDaily, dayKey, bumpStreak, ghostFor, ghostZAt,
    motionScale, damp, rebuildRoute, update, writeSave,
    damage, repair, seize, condK, powerMul, climbMul, momCap, laneRateNow, condBonusMul,
    platform, get cloud() { return cloud; }, applyMergedSave, normalizeSave, maybeAskReview, paintPlatformChips,
    quitRun, commitRun, checkpointRun, recoverCheckpoint, clearCheckpoint, showRecovery: (m) => showRecovery(m),
    verb, updateVerb, coastTime, coastStep, CAM_PORT, audio, bumpCombo, bankChain, breakChain, comboMul, momMul, fault, updateFlow,
    doFlatInput, chainDecayM, unlocked, announceUnlocks, UNLOCKS, paintModes,
    rating, ratingN, recordScore, runVerdict, paintMeta, paintHud, updateFastLine,
    shareText, doShare,
    enterGate, missionDef,
    gradeAtRef: (z) => gradeAt(route, z),
    get lineRibbonRef() { return lineRibbon; } };
  // these are reassigned whenever the route is rebuilt, so expose them live
  // rather than as a snapshot taken at boot
  Object.defineProperties(window.__hd, {
    route: { get: () => route },
    crests: { get: () => crests },
    flatContent: { get: () => flatContent },
    flyContent: { get: () => flyContent },
    gradeContent: { get: () => gradeContent },
    validation: { get: () => validation },
  });
}

/* -------- adaptive quality: drop bloom, then shadows -------- */
function applyQuality() {
  post.bloom = perf.level >= 2;
  renderer.shadowMap.enabled = perf.level >= 1;
  sunLight.castShadow = perf.level >= 1;
  // level 0 drops the composer completely and tone-maps in the renderer.
  // On a tile-based mobile GPU every full-screen pass drags the frame out of
  // on-chip tile memory and back; hardware MSAA in the default framebuffer is
  // nearly free by comparison. Losing grain and vignette is a fair trade for
  // three round trips through main memory.
  post.enabled = perf.level >= 1;
  renderer.toneMapping = post.enabled ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
  if (post.matComp) post.matComp.uniforms.uGrain.value = perf.level >= 2 ? 0.006 : 0.003;
  if (hud.fx) hud.fx.textContent = perf.level >= 2 ? 'GRAPHICS · HIGH' : perf.level === 1 ? 'GRAPHICS · MED' : 'GRAPHICS · LOW';
  scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
}

/* Adaptive quality, in the order that costs the player least.

   Resolution first, effects second. A 12% resolution drop is close to
   invisible in motion; losing bloom or shadows is not. And it is measured
   against the DEVICE'S OWN refresh rate: an 8.3 ms budget on a 120 Hz panel,
   16.7 ms on a 60 Hz one. Hysteresis and a settle counter stop it oscillating
   between two states, which looks far worse than simply running at the lower
   one. */
function autoQuality(ms) {
  if (perf.manual) return;
  perf.samples.push(ms);
  if (perf.samples.length < 60) return;
  perf.samples.sort((a, b) => a - b);
  const med = perf.samples[perf.samples.length >> 1];   // median, not mean:
  perf.samples.length = 0;                              // one GC spike is not a trend
  perf.checked++;
  if (perf.checked < 2) return;                         // ignore warm-up
  if (perf.cool > 0) { perf.cool--; return; }

  const budget = 1000 / Math.max(30, perf.hz);
  if (med > budget * 1.25) {
    if (perf.scale > 0.42) {
      perf.scale = Math.max(0.42, perf.scale - 0.18);
      resize(); perf.cool = 3;
    } else if (perf.level > 0) {
      perf.level--; applyQuality(); perf.cool = 4;
    }
  } else if (med < budget * 0.72) {
    // climb back slowly, and never past where we started
    if (perf.level < perf.levelMax) { perf.level++; applyQuality(); perf.cool = 8; }
    else if (perf.scale < 1) { perf.scale = Math.min(1, perf.scale + 0.09); resize(); perf.cool = 8; }
  }
}

/* Budget by PIXELS, not by devicePixelRatio.

   A modern phone reports a DPR of 3 or more. On a 1080x2400 panel that is a
   23-megapixel back buffer, and fill-rate cost is quadratic, so honouring DPR
   is simply not an option — but neither is a flat `min(dpr, 2)`, because that
   still asks a budget phone and a flagship for the same work. Instead: decide
   how many pixels this device has earned, and derive the ratio from the
   window size. `perf.scale` is then the adaptive knob — dropping resolution
   costs far less visually than dropping effects, and it is the only lever
   that reliably converts a 24 ms frame into a 16 ms one. */
const PIXEL_BUDGET = 2.2e6;            // ~2.2 MPix, about 1080p worth of work

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  const raw = window.devicePixelRatio || 1;
  const fit = Math.sqrt((PIXEL_BUDGET * perf.scale) / Math.max(1, w * h));
  const dpr = clamp(Math.min(raw, fit), 0.55, 2);
  perf.dpr = dpr;
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  resizePost(w, h, dpr);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
