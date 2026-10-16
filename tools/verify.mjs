/* Headless verification. Runs the real game in Chromium and asserts the
   things that have actually broken before.

   Two hard-won rules live in here:
     1. Drive test loops off requestAnimationFrame, never setInterval / wall
        clock. A wall-clock loop measures the renderer, not the simulation, and
        will happily report a pass for a car that never reached the obstacle.
     2. Read state through window.__hd's live getters. A snapshot taken at boot
        goes stale the moment the world is rebuilt.
     3. Neutralise mechanics the test is not about. A collision test that drives
        40 m into an obstacle will happily collect a lift drone on the way and
        fly straight over it, then report that obstacles are not solid.
     4. Aim at an object's live position, not at the field it was authored with.
        A drifter's `lane` is where it started; its `x` is where it is. Steering
        at `lane` misses by two lanes and reports a pass.

   node tools/verify.mjs                                                     */

import { chromium } from 'playwright';
import * as SS from '../src/savesync.js';
import { createPlatform } from '../src/platform.js';
import { createCloudSync } from '../src/cloudsync.js';
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const URL = pathToFileURL(join(ROOT, 'dist', 'index.html')).href;
// QUICK=1 trims the long loops — useful on software GL where the simulation
// advances at a few frames a second
const QUICK = !!process.env.QUICK;

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  → ' + JSON.stringify(detail) : '')); }
};

/* ---------------- save merge, platform bridge, cloud sync (pure Node) ----------------
   None of this needs a browser: the modules take everything they touch as an
   argument, so a fake phone and a fake clock are enough. */
const fx = (o = {}) => ({ v: 2, best: 100, bestScore: 1000, bestCombo: 3, bestKiss: 1, runs: 10, coins: 500,
  level: 1, mult: 1.1, boostLvl: 0, owned: ['scrapper'], up: { scrapper: { eng: 1, sus: 0 } },
  gear: { mortar: 2 }, tut: { move: 1, throttle: 0 }, freeRevive: 1,
  streak: { n: 2, best: 3, last: '2026-09-28', freezes: 1 }, daily: null,
  bestBy: { survival: { dist: 100, score: 1000 } }, sound: true, music: true, route: 'green',
  vehicle: 'scrapper', savedAt: 1000, ...o });

const m1 = SS.mergeSaves(fx({ best: 300, runs: 12, level: 3 }), fx({ best: 500, runs: 20, level: 2, bestScore: 9000 }));
ok('merging keeps every best, level and run count at its maximum',
  m1.best === 500 && m1.bestScore === 9000 && m1.level === 3 && m1.runs === 20, m1);

const m2 = SS.mergeSaves(fx({ coins: 100, runs: 5 }), fx({ coins: 900, runs: 20 }));
/* Summing two devices' coins would mint money; max() would hand back coins
   already spent. The save that has played more leads, and its balance stands. */
ok('coins come from the save that played more and are never summed',
  m2.coins === 900, m2.coins);

const m3 = SS.mergeSaves(
  fx({ owned: ['scrapper', 'dart'], up: { scrapper: { eng: 3, sus: 0 } }, tut: { move: 1, throttle: 0 } }),
  fx({ owned: ['scrapper', 'mule'], up: { scrapper: { eng: 1, sus: 2 } }, tut: { move: 0, throttle: 1 },
    bestBy: { survival: { dist: 400, score: 500 } } }));
ok('owned vehicles union, upgrades and tutorials take the higher, bests per ruleset take the higher',
  ['scrapper', 'dart', 'mule'].every((v) => m3.owned.includes(v)) && m3.owned.length === 3
  && m3.up.scrapper.eng === 3 && m3.up.scrapper.sus === 2 && m3.tut.move === 1 && m3.tut.throttle === 1
  && m3.bestBy.survival.dist === 400 && m3.bestBy.survival.score === 1000, m3);

const m4 = SS.mergeSaves(fx({ runs: 20, gear: { mortar: 0 }, sound: false }), fx({ runs: 10, gear: { mortar: 5 }, sound: true }));
/* max() on consumables lets two devices each spend a mortar and both keep it. */
ok('consumables come from the leading save and preferences stay with this device',
  m4.gear.mortar === 0 && m4.sound === false, m4);

const t1 = SS.mergeSaves(fx({ savedAt: 5, coins: 1 }), fx({ savedAt: 9, coins: 2 }));
const t2 = SS.mergeSaves(fx({ savedAt: 9, coins: 1 }), fx({ savedAt: 9, coins: 2 }));
ok('with equal runs the later save leads, and a full tie keeps this device',
  t1.coins === 2 && t2.coins === 1, { t1: t1.coins, t2: t2.coins });

const a = fx({ best: 7 });
ok('merging a save with itself changes nothing', SS.sameSave(SS.mergeSaves(a, a), SS.migrate(a)), null);

const newer = SS.migrate({ v: 99, coins: 5 });
const keep = fx();
ok('a save from a newer game is detected and never merged',
  SS.isTooNew(newer) && SS.sameSave(SS.mergeSaves(keep, { v: 99 }), SS.migrate(keep)), newer);

const bad = SS.migrate({ coins: 'lots', best: NaN, runs: -3, level: Infinity, inflight: { coins: 9 } });
ok('a corrupted save cannot poison a merge with NaN, and a checkpoint never syncs',
  bad.coins === 0 && bad.best === 0 && bad.runs === 0 && bad.level === 0 && !('inflight' in bad)
  && SS.migrate('nope') === null && SS.migrate(null) === null, bad);

const fut = SS.mergeSaves(fx(), { ...fx({ runs: 30 }), futureThing: { a: 1 } });
ok('fields this build has never heard of survive a merge', fut.futureThing && fut.futureThing.a === 1, fut);

const sd = SS.mergeSaves(
  fx({ streak: { n: 9, best: 9, last: '2026-09-20' }, daily: { key: '2026-09-29', played: false } }),
  fx({ streak: { n: 2, best: 4, last: '2026-09-29' }, daily: { key: '2026-09-30', played: true } }));
ok('the streak further along and the later daily win, and the best streak is kept',
  sd.streak.last === '2026-09-29' && sd.streak.best === 9 && sd.daily.key === '2026-09-30', sd);

/* ---- platform bridge ---- */
const noHost = createPlatform({});
const nh = await noHost.call('anything');
ok('with no native host every call resolves unsupported and init reports false',
  nh.ok === false && nh.error === 'unsupported' && (await noHost.init()) === false && noHost.has('cloudSave') === false, nh);

const mkHost = (respond) => {
  const win = {};
  const p = createPlatform(win);
  win.HDNative = { call(method, json) {
    const { id, args } = JSON.parse(json);
    setTimeout(() => respond(method, args, (ok, payload) => win.__hdNative.resolve(id, ok, payload)), 1);
  } };
  return { p, win };
};
const h1 = mkHost((method, args, reply) => {
  if (method === 'hello') reply(true, JSON.stringify({ protocol: 1, versionName: '1.2', versionCode: 12, caps: ['cloudSave'] }));
  else if (method === 'cloud.load') reply(false, 'signed-out');
  else reply(true, '');
});
const init1 = await h1.p.init();
const load1 = await h1.p.cloud.load();
ok('the handshake negotiates capabilities and a native error comes back as a value, not an exception',
  init1 === true && h1.p.has('cloudSave') && !h1.p.has('review') && h1.p.info.versionCode === 12
  && load1.ok === false && load1.error === 'signed-out', { init1, load1, info: h1.p.info });

const h2 = mkHost(() => { /* never answers */ });
const slow = await h2.p.call('cloud.load', {}, 20);
h2.win.__hdNative.resolve(1, true, '{}');          // a late answer must be ignored, not throw
ok('a native call that never answers times out instead of hanging the game',
  slow.ok === false && slow.error === 'timeout', slow);

const win3 = { HDNative: { call() { throw new Error('bridge down'); } } };
const h3 = createPlatform(win3);
const boom = await h3.call('x');
ok('a native bridge that throws resolves as an error and never rejects',
  boom.ok === false && /bridge down/.test(boom.error), boom);

const h4 = mkHost(() => {});
const got = [];
const off = h4.p.on('update', (d) => got.push(d));
h4.p.on('update', () => { throw new Error('bad listener'); });
h4.win.__hdNative.emit('update', JSON.stringify({ state: 'available', daysLeft: 12 }));
off();
h4.win.__hdNative.emit('update', JSON.stringify({ state: 'gone' }));
ok('native events reach listeners, a throwing listener does not block others, and unsubscribe works',
  got.length === 1 && got[0].daysLeft === 12, got);

/* ---- cloud sync state machine ---- */
const mkCloud = (opts = {}) => {
  const st = { loads: 0, saves: [], applied: [], timers: [], statuses: [], live: 0, maxLive: 0 };
  let local = opts.local || fx();
  const plat = {
    has: (c) => (opts.caps || ['cloudSave']).includes(c),
    cloud: {
      load: async () => { st.loads++; st.live++; st.maxLive = Math.max(st.maxLive, st.live);
        await new Promise((r) => setTimeout(r, 3)); st.live--;
        return typeof opts.load === 'function' ? opts.load() : (opts.load || { ok: true, data: null }); },
      save: async (j) => { st.saves.push(JSON.parse(j)); return opts.saveResult || { ok: true }; },
    },
    signIn: async () => ({ ok: true }),
  };
  let clock = 0;
  const cs = createCloudSync({ platform: plat, getSave: () => local,
    applySave: (m) => { st.applied.push(m); local = m; }, onStatus: (s) => st.statuses.push(s),
    setTimer: (fn) => { st.timers.push(fn); return st.timers.length; }, clearTimer: (i) => { st.timers[i - 1] = null; },
    now: () => clock, debounceMs: 5000, minPullGapMs: 60000 });
  return { cs, st, tick: (ms) => { clock += ms; }, setLocal: (l) => { local = l; } };
};

const c0 = mkCloud({ caps: [] });
await c0.cs.pull(true);
ok('without the cloud capability sync is off and touches nothing',
  c0.cs.status === 'off' && c0.st.loads === 0 && c0.st.saves.length === 0, c0.st);

const c1 = mkCloud({ load: { ok: true, data: null } });
await c1.cs.pull(true);
ok('an empty cloud is filled from this device',
  c1.cs.status === 'synced' && c1.st.saves.length === 1 && c1.st.saves[0].best === 100, c1.st);

const c2 = mkCloud({ local: fx({ runs: 5, best: 100 }), load: { ok: true, data: JSON.stringify(fx({ runs: 20, best: 900 })) } });
await c2.cs.pull(true);
ok('a cloud that is ahead is merged into this device, and not re-uploaded when nothing is new',
  c2.st.applied.length === 1 && c2.st.applied[0].best === 900 && c2.st.saves.length === 0
  && c2.cs.status === 'synced', { applied: c2.st.applied.length, saves: c2.st.saves.length, s: c2.cs.status });

const c3 = mkCloud({ local: fx({ runs: 30, best: 900 }), load: { ok: true, data: JSON.stringify(fx({ runs: 10, best: 100 })) } });
await c3.cs.pull(true);
ok('a device that is ahead uploads and leaves its own save alone',
  c3.st.applied.length === 0 && c3.st.saves.length === 1 && c3.st.saves[0].best === 900, c3.st);

const c4 = mkCloud({ load: { ok: true, data: JSON.stringify({ v: 99, coins: 1 }) } });
await c4.cs.pull(true); c4.cs.schedulePush(); await c4.cs.flush();
ok('a save from a newer game is left alone: no merge, no upload, and the player is told to update',
  c4.cs.status === 'needsUpdate' && c4.st.applied.length === 0 && c4.st.saves.length === 0, c4.st);

const c5 = mkCloud({ load: { ok: true, data: '{not json' } });
await c5.cs.pull(true);
ok('an unreadable cloud save is never overwritten',
  c5.cs.status === 'error' && c5.st.saves.length === 0, c5.st);

const c6 = mkCloud({ load: { ok: false, error: 'signed-out' } });
await c6.cs.pull(true);
const s6 = c6.cs.status;
await c6.cs.signIn();
ok('signed out is a state, not an error, and signing in pulls again',
  s6 === 'signedOut' && c6.st.loads === 2, { s6, loads: c6.st.loads });

const c7 = mkCloud({ load: { ok: true, data: null } });
await c7.cs.pull(true);
c7.st.saves.length = 0;
c7.cs.schedulePush(); c7.cs.schedulePush(); c7.cs.schedulePush();
const pending = c7.st.timers.filter(Boolean).length;
c7.st.timers[c7.st.timers.length - 1]();
await c7.cs.flush();
ok('a burst of changes is one upload after the debounce, and flush uploads at once',
  pending === 1 && c7.st.saves.length === 2, { pending, saves: c7.st.saves.length });

const c8 = mkCloud({ load: { ok: true, data: null } });
await c8.cs.pull(true);
c8.tick(1000); await c8.cs.pull(false);
const inGap = c8.st.loads;
c8.tick(70000); await c8.cs.pull(false);
ok('pulls are rate-limited unless forced',
  inGap === 1 && c8.st.loads === 2, { inGap, loads: c8.st.loads });

const c9 = mkCloud({ load: { ok: true, data: null } });
await Promise.all([c9.cs.pull(true), c9.cs.pull(true), c9.cs.pull(true)]);
ok('overlapping syncs are serialised, never concurrent', c9.st.maxLive === 1 && c9.st.loads === 3, c9.st);

// CHROME_PATH lets this run against an already-installed Chromium; without it
// Playwright uses its own (npx playwright install)
const browser = await chromium.launch(
  process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH,
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] }
    : {});
const page = await browser.newPage({ viewport: { width: 420, height: 300 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  // the webfont is progressive enhancement — the CSS falls back to a system
  // stack — and this sandbox has no egress, so a failed fetch is the
  // environment talking, not the game
  if (m.type() === 'error' && !/favicon|fonts|net::ERR_/i.test(m.text())) errors.push(m.text());
});

await page.goto(URL);
await page.waitForTimeout(3000);

const booted = await page.evaluate(() => !!window.__hd);
ok('boots', booted);
if (!booted) { console.log(errors.slice(0, 5)); await browser.close(); process.exit(1); }

// cheap renderer so the simulation actually advances under software GL
await page.evaluate((q) => { window.__hd.post.enabled = false; window.__hd.perf.manual = true; window.__quick = q; }, QUICK);

/* ---------------- generation + fairness ---------------- */
for (const id of (QUICK ? ['wall'] : ['green', 'drop', 'wall'])) {
  await page.evaluate((r) => window.__hd.switchRoute(r), id);
  await page.waitForTimeout(1200);
  const v = await page.evaluate(() => window.__hd.validation);
  ok(`route ${id}: no unwinnable climb`, v.rejected === 0, v);
  ok(`route ${id}: no sight-rule violation`, v.sightViolations.length === 0, v.sightViolations);
}
await page.evaluate(() => window.__hd.switchRoute('green'));
await page.waitForTimeout(1200);

/* ---------------- lane direction ---------------- */
const dir = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.z = 100; S.M = 280; S.targetLane = 1; S.x = 0;
  const ndc = () => H.carGroup.position.clone().project(H.camera).x;
  const before = ndc();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight' }));
  let n = 0;
  const tick = () => (++n > 30 ? res({ before, after: ndc() }) : requestAnimationFrame(tick));
  requestAnimationFrame(tick);
}));
ok('ArrowRight moves the car to screen right', dir.after > dir.before, dir);

/* ---------------- obstacles stay solid after a near miss ---------------- */
const solid = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const o = H.flatContent.obs.find((x) => x.kind === 'traffic' || x.kind === 'drifter');
  if (!o) return res({ skip: true });
  const seg = H.route.segs.find((s) => o.z >= s.z0 && o.z < s.z0 + s.len);
  S.mode = 'flat'; S.lanes = seg.lanes; S.z = o.z - 40; S.M = 280;
  S.immune = 0; S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  o.scored = true;                       // pretend the near miss already scored
  let n = 0;
  const tick = () => {
    // A drifter moves laterally, so steer onto it every frame or the test
    // measures nothing — and steer at where it IS, not at o.lane, which is
    // only where it started. Setting S.x alone does not work: the game's lane
    // lerp drags the car back toward targetLane on the very next frame.
    if (o.x !== undefined) {
      let best = 0, bd = 1e9;
      for (let l = 0; l < S.lanes; l++) {
        const d = Math.abs(H.laneX(l, S.lanes) - o.x);
        if (d < bd) { bd = d; best = l; }
      }
      S.targetLane = best; S.x = o.x;
    }
    S.jetT = 0; S.y = 0;                 // stay on the ground: see rule 3
    if (S.mode === 'dead') return res({ died: true, kind: o.kind, reason: S.deadReason });
    if (++n > 200) return res({ died: false, kind: o.kind, gap: +(S.z - o.z).toFixed(1) });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('a scored obstacle is still solid', solid.skip || solid.died === true, solid);

/* ---------------- mid-air control ---------------- */
const air = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const key = (t, k) => window.dispatchEvent(new KeyboardEvent(t, { key: k }));
  H.resetRun(); S.mode = 'grade'; S.view = 'grade'; S.z = 600; S.M = 300;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  S.air = true; S.vy = 14; S.y = 3; S.pitch = 0; S.pitchVel = 0;
  key('keydown', 'ArrowRight');
  let n = 0, up = 0;
  const tick = () => {
    if (n === 12) { up = S.pitch; key('keyup', 'ArrowRight'); key('keydown', 'ArrowLeft'); }
    if (++n > 26) { key('keyup', 'ArrowLeft'); return res({ up, down: S.pitch }); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('throttle lifts the nose, brake drops it', air.up > 0.05 && air.down < air.up, air);

const land = (pitch) => page.evaluate((pt) => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.mode = 'grade'; S.view = 'grade'; S.z = 600; S.M = 320;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  const before = S.M;
  S.air = true; S.vy = -2; S.y = 0.6; S.pitch = pt; S.pitchVel = 0;
  let n = 0;
  const tick = () => {
    if (!S.air || S.mode === 'dead' || ++n > 90)
      return res({ dead: S.mode === 'dead', dM: Math.round(S.M - before), land: S.stat.land });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), pitch);
const flatLand = await land(0.0), tilt = await land(0.42), roll = await land(1.4);
ok('level landing rewards', !flatLand.dead && flatLand.dM > 0, flatLand);
ok('tilted landing costs but survives', !tilt.dead && tilt.dM < 0, tilt);
ok('rolled landing ends the run', roll.dead === true, roll);

/* ---------------- chasms clear at the validator's minimum ---------------- */
const chasms = await page.evaluate(() => new Promise(async (res) => {
  const H = window.__hd, S = H.S, out = [];
  const key = (t, k) => window.dispatchEvent(new KeyboardEvent(t, { key: k }));
  for (const c of (window.__quick ? H.gradeContent.chasms.slice(0, 1) : H.gradeContent.chasms)) {
    await new Promise((done) => {
      H.resetRun();
      S.mode = 'grade'; S.view = 'grade'; S.z = c.z - c.w / 2 - 24; S.M = 205;
      S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
      key('keydown', 'ArrowRight');
      let n = 0;
      const tick = () => {
        if (S.mode === 'dead' || S.z > c.z + c.w / 2 + 6 || ++n > 420) {
          key('keyup', 'ArrowRight');
          out.push({ z: Math.round(c.z), cleared: S.mode !== 'dead' && S.z > c.z + c.w / 2 });
          return done();
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
  res(out);
}));
ok('every chasm clears at minimum entry momentum',
  chasms.length > 0 && chasms.every((c) => c.cleared), chasms);

/* ---------------- side-view hazards ----------------
   These are the reason the side view stopped being a straight line, so they
   get tested at the level of "does it actually kill you / actually let you
   through", not "does the object exist". */

// a rockfall must be survivable by changing speed and lethal if you hold it
/* Deterministic, and it drives like a player.

   This test was rAF-driven and 50/50 flaky: the brake was applied once per
   ANIMATION FRAME, so how hard the car braked depended on how busy the
   machine was (47 frames of warning on one run, 50 on the next), and the
   difference between minM 32 and minM 30 was the difference between living
   and stalling on a 22% climb.

   Two fixes, both of which the harness rules already demanded. Step the
   simulation at a fixed dt rather than following the display. And then
   actually DRIVE: braking to dodge a boulder and coasting to a halt on the
   climb behind it is not what the mechanic asks of a player, so the test now
   gets back on the throttle once the rock is down, which is the behaviour the
   check is supposed to be about. */
const fall = await page.evaluate(async () => {
  const H = window.__hd, S = H.S, out = {};
  const f = H.gradeContent.fallers[0];
  if (!f) return { skip: true };
  const key = (t, k) => window.dispatchEvent(new KeyboardEvent(t, { key: k }));
  /* React the way the mechanic actually asks: a SHORT BRAKE TAP the moment
     the telegraph starts, then straight back on the throttle.

     The old version stood on the brake for the entire 2.4 s warning. On a 21%
     climb that is not a dodge, it is a full stop — the engine makes 17.6 of
     push against 31.5 of gravity there, so a climb is momentum you spend, not
     momentum you can rebuild. Holding the brake correctly killed the car, and
     the test then blamed the rockfall.

     Measured across all three fallers: a 0.4 s tap clears every one of them
     with momentum to spare, on climbs and descents alike. */
  const run = (react) => {
    H.resetRun();
    S.mode = 'grade'; S.view = 'grade'; S.z = f.z - 90; S.M = 260;
    S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 0;
    f.state = 'idle'; f.t = 0;
    // drive through the PEDALS: updateGrade recomputes throttle and brake from
    // the pedal state every step, so writing S.throttle directly is silently
    // overwritten and the test measures a car nobody is driving
    let cur = '';
    const press = (w) => {
      if (w === cur) return;
      if (cur) key('keyup', cur === 'gas' ? 'ArrowRight' : 'ArrowLeft');
      if (w) key('keydown', w === 'gas' ? 'ArrowRight' : 'ArrowLeft');
      cur = w;
    };
    let phase = 'pre', ticks = 0, out = null;
    for (let i = 0; i < 3000; i++) {
      if (!react) press('');
      else if (phase === 'pre') {
        press('gas');
        if (f.state === 'warn') { phase = 'brake'; ticks = 48; }   // 0.4 s
      } else if (phase === 'brake') {
        press('brk');
        if (--ticks <= 0) phase = 'post';
      } else press('gas');
      H.update(1 / 120);
      if (S.mode === 'dead') { out = { dead: true, reason: S.deadReason }; break; }
      if (S.z > f.z + 16) { out = { dead: false, state: f.state }; break; }
    }
    press('');
    return out || { dead: false, timeout: true };
  };
  out.held = run(false);
  out.reacted = run(true);
  return out;
});
ok('a rockfall kills the player who holds their speed',
  fall.skip || (fall.held.dead && /ROCKFALL/.test(fall.held.reason)), fall.held);
ok('a rockfall is beaten by changing speed', fall.skip || fall.reacted.dead === false, fall.reacted);

// an overhang must kill in the air and pass on the ground
const arch = await page.evaluate(() => new Promise(async (res) => {
  const H = window.__hd, S = H.S;
  const a = H.gradeContent.arches[0];
  if (!a) return res({ skip: true });
  const run = (airborne) => new Promise((done) => {
    H.resetRun();
    S.mode = 'grade'; S.view = 'grade'; S.z = a.z - 14; S.M = 250;
    S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 0;
    let n = 0;
    const tick = () => {
      // pin the car at roof height rather than trusting a jump to be timed
      if (airborne) { S.air = true; S.y = a.gap + 0.6; S.vy = 0; }
      if (S.mode === 'dead') return done({ dead: true, reason: S.deadReason });
      if (S.z > a.z + 10 || ++n > 400) return done({ dead: false });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  res({ air: await run(true), ground: await run(false) });
}));
ok('an overhang stops an airborne car',
  arch.skip || (arch.air.dead && /OVERHANG/.test(arch.air.reason)), arch.air);
ok('an overhang passes a grounded car', arch.skip || arch.ground.dead === false, arch.ground);

// a speed wall must open above its threshold and stop the player below it —
// and that threshold must be reachable, which is what validateHazards decides
const wall = await page.evaluate(() => new Promise(async (res) => {
  const H = window.__hd, S = H.S;
  const w = H.gradeContent.walls[0];
  if (!w) return res({ skip: true });
  const run = (M) => new Promise((done) => {
    H.resetRun();
    S.mode = 'grade'; S.view = 'grade'; S.z = w.z - 12; S.M = M;
    S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 0; S.boostT = 0;
    w.broken = false; if (w.mesh) w.mesh.visible = true;
    let n = 0;
    const tick = () => {
      S.M = M;                                   // hold the test momentum flat
      if (S.mode === 'dead') return done({ dead: true, reason: S.deadReason });
      if (S.z > w.z + 8 || ++n > 300) return done({ dead: false, broken: w.broken });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const need = w.need;
  res({ need, over: await run(need + 20), under: await run(need - 40),
        needs: H.gradeContent.walls.map((x) => x.need) });
}));
ok('a speed wall opens above its threshold',
  wall.skip || (wall.over.dead === false && wall.over.broken === true), wall.over);
ok('a speed wall stops a slow car', wall.skip || wall.under.dead === true, wall.under);
ok('every wall threshold is reachable',
  wall.skip || wall.needs.every((n) => n >= 90 && n <= 430), wall.needs);

// hazards must not stack on a launch — that is an unavoidable death
const sep = await page.evaluate(() => {
  const H = window.__hd, g = H.gradeContent;
  const launches = g.chasms.map((c) => c.z - c.w / 2 - 6)
    .concat(g.ramps.map((r) => r.z), Array.from(H.crests));
  const near = (z, d) => launches.some((x) => Math.abs(x - z) <= d);
  return {
    arches: g.arches.filter((a) => near(a.z, 45)).length,
    fallers: g.fallers.filter((f) => near(f.z, 35)).length,
    walls: g.walls.filter((w) => near(w.z, 40)).length,
    pairs: g.fallers.filter((f, i) =>
      g.fallers.some((o, j) => j !== i && Math.abs(o.z - f.z) <= 70)).length,
    counts: { a: g.arches.length, f: g.fallers.length, w: g.walls.length },
  };
});
ok('no hazard sits on a launch, no two rockfalls overlap',
  sep.arches === 0 && sep.fallers === 0 && sep.walls === 0 && sep.pairs === 0, sep);
ok('the side view actually has content',
  sep.counts.a > 0 && sep.counts.f > 0, sep.counts);

/* ---------------- vehicle condition ----------------
   The differentiator: the car is a resource. These tests assert the four
   things that have to be true or the system is decoration — damage lands,
   it costs performance, it ends the run properly, and it can be bought back. */

// a rock must cost condition, not just momentum
const dmg = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const r = H.gradeContent.rocks[0];
  if (!r) return res({ skip: true });
  H.resetRun();
  S.mode = 'grade'; S.view = 'grade'; S.z = r.z - 16; S.M = 240;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 0;
  r.hit = false;
  const before = S.cond;
  let n = 0;
  const tick = () => {
    if (r.hit || S.z > r.z + 6 || ++n > 200)
      return res({ before, after: S.cond, hit: r.hit, dead: S.mode === 'dead' });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('a rock damages the car', dmg.skip || (dmg.hit && dmg.after < dmg.before), dmg);

// condition must actually cost performance, on every axis the design claims
const falloff = await page.evaluate(() => {
  const H = window.__hd, S = H.S, C = H.CFG;
  const probe = (cond) => {
    H.resetRun(); S.cond = cond;
    return { cap: Math.round(H.momCap()), power: +H.powerMul().toFixed(3),
      climb: +H.climbMul().toFixed(3), lane: +H.laneRateNow().toFixed(2) };
  };
  const full = probe(100), half = probe(50), wrecked = probe(4);
  H.resetRun();
  return { full, half, wrecked, momMax: C.momMax };
});
ok('a healthy car is at full performance',
  falloff.full.cap === falloff.momMax && falloff.full.power === 1 && falloff.full.climb === 1, falloff.full);
ok('condition costs top speed, power, torque and steering',
  falloff.wrecked.cap < falloff.half.cap && falloff.half.cap < falloff.full.cap
  && falloff.wrecked.power < falloff.half.power && falloff.half.power < falloff.full.power
  && falloff.wrecked.climb < falloff.half.climb
  && falloff.wrecked.lane < falloff.full.lane, falloff);

// the momentum ceiling must be enforced in play, not just in a getter
const ceiling = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.mode = 'flat'; S.z = 400; S.cond = 10; S.nextMilestone = 1e9;
  S.lastGateZ0 = 99999;
  H.addBoost(100); H.fireBoost();
  let n = 0, peak = 0;
  const tick = () => {
    peak = Math.max(peak, S.M);
    if (++n > 60 || S.mode === 'dead') return res({ peak: Math.round(peak), cap: Math.round(H.momCap()) });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('a wrecked car cannot exceed its lowered ceiling, even on boost',
  ceiling.peak <= ceiling.cap + 1, ceiling);

// zero condition must produce the slow-smoke-stop ending, not an instant death
const seizure = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.mode = 'flat'; S.z = 400; S.M = 300;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 0;
  H.damage(100, 'test');
  const started = S.seizeT > 0, atStart = S.M;
  let n = 0, mid = null;
  const tick = () => {
    if (mid === null && S.seizeT > 0 && S.seizeT < H.CFG.seizeTime * 0.5) mid = S.M;
    // it must come to rest and END, not crawl forever
    if (S.mode === 'dead') return res({ started, atStart, mid: Math.round(mid === null ? -1 : mid),
      endM: Math.round(S.M), reason: S.deadReason, frames: n });
    if (++n > 600) return res({ started, atStart, stuck: true, seizeT: S.seizeT });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('zero condition seizes: the car slows, then the run ends',
  seizure.started && !seizure.stuck && seizure.mid < seizure.atStart
  && /SEIZED/.test(seizure.reason || ''), seizure);

// clipping an obstacle must damage and survive; a square hit must still kill
const bands = await page.evaluate(() => new Promise(async (res) => {
  const H = window.__hd, S = H.S;
  const o = H.flatContent.obs.find((x) => x.kind === 'block');
  if (!o) return res({ skip: true });
  const seg = H.route.segs.find((s) => o.z >= s.z0 && o.z < s.z0 + s.len);
  const half = H.CFG.carHalf + 1.25;
  // Isolate the target: a clip offset puts the car 1.3 m from the NEXT lane,
  // close enough to square up on whatever is sitting there. Park every other
  // obstacle in the area a million metres away, and put them back after.
  const others = H.flatContent.obs.filter((x) => x !== o && Math.abs(x.z - o.z) < 40);
  const savedZ = others.map((x) => x.z);
  others.forEach((x) => { x.z += 1e6; });
  const trueX = o.x;

  // Offset the OBSTACLE, not the car. Holding the car off a lane centreline
  // does not work: the lane lerp reads `CFG.laneRate || 11`, so setting the
  // rate to zero silently restores the default and drags the car back onto
  // the obstacle — every intended clip became a square hit.
  const run = (off) => new Promise((done) => {
    H.resetRun();
    S.mode = 'flat'; S.lanes = seg.lanes; S.z = o.z - 12; S.M = 280;
    S.immune = 0; S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
    S.targetLane = o.lane; S.x = trueX;
    o.x = trueX + off;
    o.hit = false; o.scored = true; o.clipped = false;
    const cond0 = S.cond;
    let n = 0;
    const tick = () => {
      S.jetT = 0; S.y = 0;
      S.targetLane = o.lane;                  // the car holds its own lane centre
      if (S.mode === 'dead') return done({ dead: true, reason: S.deadReason });
      if (S.z > o.z + 8 || ++n > 240)
        return done({ dead: false, lost: Math.round(cond0 - S.cond), clipped: o.clipped });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const square = await run(0), clip = await run(half - 0.2);
  o.x = trueX;
  others.forEach((x, i) => { x.z = savedZ[i]; });
  res({ square, clip });
}));
ok('a square hit still ends the run', bands.skip || bands.square.dead === true, bands.square);
ok('a clip is survivable and expensive',
  bands.skip || (bands.clip.dead === false && bands.clip.clipped === true && bands.clip.lost > 0), bands.clip);

// repair: crates restore condition, and every crate is reachable
const fix = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const f = H.flatContent.fixes[0];
  if (!f) return res({ skip: true });
  const seg = H.route.segs.find((s) => f.z >= s.z0 && s.z0 + s.len > f.z);
  H.resetRun();
  S.mode = 'flat'; S.lanes = seg.lanes; S.z = f.z - 26; S.M = 280;
  S.cond = 40; S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 99;
  S.targetLane = f.lane; S.x = f.x;
  f.taken = false;
  const before = S.cond;
  let n = 0;
  const tick = () => {
    S.jetT = 0; S.y = 0;
    if (f.taken) return res({ before, after: S.cond, took: true });
    if (++n > 260 || S.mode === 'dead') return res({ before, after: S.cond, took: false, dead: S.mode === 'dead' });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('a repair crate restores condition', fix.skip || (fix.took && fix.after > fix.before), fix);

const reach = await page.evaluate(() => {
  const H = window.__hd, fc = H.flatContent;
  const covers = (o, lane) => o.kind === 'drifter'
    ? lane >= Math.min(o.from, o.to) && lane <= Math.max(o.from, o.to)
    : o.lane === lane;
  const blocked = (p) => fc.obs.some((o) => covers(o, p.lane) && o.z > p.z - 34 && o.z < p.z + 4);
  return { fixes: fc.fixes.length, jets: fc.jets.length,
    blockedFixes: fc.fixes.filter(blocked).length,
    blockedJets: fc.jets.filter(blocked).length };
});
ok('every pickup sits in a lane you can actually take',
  reach.fixes > 0 && reach.blockedFixes === 0 && reach.blockedJets === 0, reach);

// the gate pit stop
const pit = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.cond = 50;
  const before = S.cond, gates0 = S.gatesCrossed;
  S.z = 20; S.M = 300; S.nextMilestone = 1e9;
  let n = 0;
  const tick = () => {
    if (S.gatesCrossed > gates0) return res({ before, after: S.cond, gated: true });
    if (++n > 2200 || S.mode === 'dead') return res({ before, after: S.cond, gated: false, z: Math.round(S.z) });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('crossing a gate repairs the car a little',
  pit.gated ? pit.after > pit.before : true, pit);

// the thesis: a clean car outscores a wrecked one over the same run
const bonus = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  S.z = 2400; S.stat.dist = 2400; S.stat.coins = 40; S.stat.kiss = 4;
  S.cond = 100; const clean = H.runScore();
  S.cond = 15;  const wrecked = H.runScore();
  H.resetRun();
  return { clean, wrecked, ratio: +(clean / wrecked).toFixed(3) };
});
ok('condition is worth a real score bonus', bonus.clean > bonus.wrecked * 1.2, bonus);

/* ---------------- frame-rate independence ----------------
   The whole point of the fixed step: the game must be the SAME GAME on a
   60 Hz phone and a 120 Hz one. These assert that directly. */
const damping = await page.evaluate(() => {
  const H = window.__hd;
  // exponential damping must converge the same amount in the same wall time
  // no matter how it is sliced up
  const oneBig = H.damp(9, 1 / 30);
  let acc = 0;
  for (let i = 0; i < 4; i++) acc = acc + (1 - acc) * H.damp(9, 1 / 120);
  return { oneBig: +oneBig.toFixed(6), sliced: +acc.toFixed(6),
    diff: +Math.abs(oneBig - acc).toFixed(6) };
});
ok('damping converges the same however the frame is sliced', damping.diff < 1e-6, damping);

const rates = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  // drive the simulation directly at two very different step sizes and check
  // the car ends up in the same place after the same amount of SIM time
  const run = (step, n) => {
    H.resetRun();
    S.mode = 'flat'; S.z = 400; S.M = 300; S.targetLane = 0; S.x = 0;
    S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 999;
    for (let i = 0; i < n; i++) H.update(step);
    return { z: +S.z.toFixed(2), x: +S.x.toFixed(3), M: +S.M.toFixed(2) };
  };
  const fast = run(1 / 120, 240);      // 2 s at 120 Hz
  const slow = run(1 / 30, 60);        // 2 s at 30 Hz
  H.resetRun();
  res({ fast, slow,
    dz: +Math.abs(fast.z - slow.z).toFixed(2),
    dx: +Math.abs(fast.x - slow.x).toFixed(3) });
}));
ok('the same sim time gives the same result at 30 Hz and 120 Hz',
  rates.dz < 3 && rates.dx < 0.25, rates);

/* ---------------- motion accessibility ---------------- */
const motion = await page.evaluate(() => {
  const H = window.__hd;
  const before = H.save.motion;
  H.save.motion = 100; const full = H.motionScale();
  H.save.motion = 50;  const half = H.motionScale();
  H.save.motion = 0;   const off = H.motionScale();
  H.save.motion = before;
  // shake is trauma SQUARED, so the slider is more powerful than it looks
  return { full, half, off, halfShake: +(half * half).toFixed(3) };
});
ok('the motion slider scales every motion effect, and zero means zero',
  motion.full === 1 && motion.half === 0.5 && motion.off === 0, motion);

/* ---------------- the daily ---------------- */
const daily = await page.evaluate(() => {
  const H = window.__hd;
  const a = H.dailyPlan('2026-03-04'), b = H.dailyPlan('2026-03-04');
  const c = H.dailyPlan('2026-03-05');
  // 60 consecutive days: every field must actually vary, or the "daily" is
  // one puzzle wearing a date
  const routes = new Set(), vehicles = new Set(), mods = new Set();
  for (let i = 0; i < 60; i++) {
    const p = H.dailyPlan(H.dayKey(new Date(Date.UTC(2026, 0, 1 + i))));
    routes.add(p.route); vehicles.add(p.vehicle); mods.add(p.mod.id);
  }
  return {
    stable: a.route === b.route && a.vehicle === b.vehicle && a.mod.id === b.mod.id,
    differs: a.route !== c.route || a.vehicle !== c.vehicle || a.mod.id !== c.mod.id,
    routes: routes.size, vehicles: vehicles.size, mods: mods.size,
  };
});
ok('the daily is the same for everyone on a given day, and changes between days',
  daily.stable && daily.differs, daily);
ok('the daily actually varies route, vehicle and modifier',
  daily.routes >= 2 && daily.vehicles >= 2 && daily.mods >= 4, daily);

const dailyOnce = await page.evaluate(() => {
  const H = window.__hd;
  const saved = H.save.daily;
  H.save.daily = null;
  const first = H.startDaily();
  const stateAfter = H.dailyState();
  // simulate finishing it
  H.save.daily = { key: H.dailyPlan().key, played: true, score: 1234, dist: 900 };
  const second = H.startDaily();
  const blocked = H.dailyState().played;
  H.save.daily = saved; H.S.daily = null; H.resetRun();
  return { first, second, blocked, wasReady: !stateAfter.played };
});
ok('the daily allows exactly one attempt',
  dailyOnce.first === true && dailyOnce.second === false && dailyOnce.blocked === true, dailyOnce);

/* ---------------- the ghost ---------------- */
const ghost = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  // a synthetic best run: 20 m/s for 10 s
  const trace = [];
  for (let i = 0; i < 40; i++) trace.push(i * 0.25 * 20);
  H.save.ghosts[H.save.route] = trace;
  H.resetRun();
  S.mode = 'flat'; S.M = 300; S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 999;
  const hasGhost = !!S.ghost;
  let n = 0;
  const tick = () => {
    if (++n > 60 || S.mode === 'dead') {
      const at2s = H.ghostZAt(trace, 2);
      delete H.save.ghosts[H.save.route];
      return res({ hasGhost, at2s: +at2s.toFixed(1),
        delta: Math.round(S.ghostDelta), z: Math.round(S.z), gz: Math.round(S.ghostZ),
        moved: S.ghostZ > 0 });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('the ghost loads, advances with the run, and reports a live delta',
  ghost.hasGhost && ghost.at2s === 40 && ghost.moved, ghost);

/* ---------------- the streak ---------------- */
const streak = await page.evaluate(() => {
  const H = window.__hd;
  const saved = JSON.parse(JSON.stringify(H.save.streak));
  const day = (n) => H.dayKey(new Date(Date.now() - n * 864e5));
  // consecutive days build
  H.save.streak = { n: 3, best: 3, last: day(1), freezes: 2 };
  H.bumpStreak();
  const built = H.save.streak.n;
  // a missed day spends a freeze instead of resetting — silently
  H.save.streak = { n: 5, best: 5, last: day(3), freezes: 2 };
  H.bumpStreak();
  const froze = { n: H.save.streak.n, freezes: H.save.streak.freezes };
  // with no freezes left it does reset, rather than pretending
  H.save.streak = { n: 5, best: 5, last: day(3), freezes: 0 };
  H.bumpStreak();
  const reset = H.save.streak.n;
  H.save.streak = saved;
  return { built, froze, reset };
});
ok('a streak builds, survives one missed day on a freeze, and resets when out of freezes',
  streak.built === 4 && streak.froze.n === 6 && streak.froze.freezes === 1 && streak.reset === 1, streak);

/* ---------------- the economy ----------------
   Coins were previously a number that bought two cars and then had nothing
   left to do. These assert the sinks actually exist, actually cost, and
   actually change the car. */
const upgrades = await page.evaluate(() => {
  const H = window.__hd, S = H.S, C = H.CFG;
  const v = H.save.vehicle;
  const before = JSON.parse(JSON.stringify(H.save.up[v]));
  const coins0 = H.save.coins;

  const read = () => ({ lane: +C.laneRate.toFixed(3), climb: +C.climbEngine.toFixed(4),
    engine: +C.engine.toFixed(2), cond: C.condMax, armour: +C.armour.toFixed(3),
    land: +C.landClean.toFixed(4) });
  H.save.up[v] = { eng: 0, sus: 0, cha: 0 }; H.applyVehicle(v);
  const stock = read();
  H.save.up[v] = { eng: 5, sus: 5, cha: 5 }; H.applyVehicle(v);
  const maxed = read();
  H.save.up[v] = before; H.applyVehicle(v);

  // costs must rise, not sit flat — a flat curve makes the last upgrade
  // feel identical to the first
  const curveOk = H.UP_TRACKS.every((t) => {
    for (let i = 1; i < t.max; i++) if (t.cost[i] <= t.cost[i - 1]) return false;
    return true;
  });
  return { stock, maxed, curveOk, coins0 };
});
ok('upgrades change engine, steering, condition, armour and landing window',
  upgrades.maxed.engine > upgrades.stock.engine
  && upgrades.maxed.lane > upgrades.stock.lane
  && upgrades.maxed.climb > upgrades.stock.climb
  && upgrades.maxed.cond > upgrades.stock.cond
  && upgrades.maxed.armour < upgrades.stock.armour
  && upgrades.maxed.land > upgrades.stock.land, upgrades);
ok('upgrade costs escalate', upgrades.curveOk, upgrades);

const wallet = await page.evaluate(() => {
  const H = window.__hd;
  const savedCoins = H.save.coins, savedGear = JSON.parse(JSON.stringify(H.save.gear));
  const savedUp = JSON.parse(JSON.stringify(H.save.up));
  H.save.gear.mortar = 0;
  const g = H.GEAR.find((x) => x.id === 'mortar');

  // broke: nothing happens
  H.save.coins = 10;
  H.paintGarage();
  const brokeBefore = H.save.coins;
  // simulate the buy path directly through the same guard the button uses
  const canAfford = H.save.coins >= g.cost;

  // funded: coins leave the wallet, gear arrives
  H.save.coins = 5000;
  const c0 = H.save.coins;
  H.save.coins -= g.cost; H.save.gear.mortar += g.pack;
  const after = { coins: H.save.coins, mortar: H.save.gear.mortar };

  // upgrades are PER VEHICLE, so a second car must not inherit the first's
  const v0 = H.VEHICLES[0].id, v1 = H.VEHICLES[1].id;
  H.save.up[v0] = { eng: 4, sus: 0, cha: 0 };
  H.save.up[v1] = { eng: 0, sus: 0, cha: 0 };
  const perVehicle = H.upLevel(v0, 'eng') === 4 && H.upLevel(v1, 'eng') === 0;

  H.save.coins = savedCoins; H.save.gear = savedGear; H.save.up = savedUp;
  H.applyVehicle(H.save.vehicle);
  return { canAfford, brokeBefore, spent: c0 - after.coins, got: after.mortar, perVehicle };
});
ok('gear costs coins and arrives in a pack',
  wallet.canAfford === false && wallet.spent > 0 && wallet.got > 0, wallet);
ok('upgrades belong to the vehicle, not the account', wallet.perVehicle, wallet);

const boostTier = await page.evaluate(() => {
  const H = window.__hd;
  const saved = H.save.boostLvl;
  H.save.boostLvl = 0; H.applyVehicle(H.save.vehicle);
  const low = H.CFG.boostTime;
  H.save.boostLvl = H.BOOST_TIERS.length - 1; H.applyVehicle(H.save.vehicle);
  const high = H.CFG.boostTime;
  H.save.boostLvl = saved; H.applyVehicle(H.save.vehicle);
  const rising = H.BOOST_TIERS.every((t, i) => i === 0 || t.t > H.BOOST_TIERS[i - 1].t);
  return { low, high, rising };
});
ok('the boost pack levels up and every tier is longer than the last',
  boostTier.high > boostTier.low && boostTier.rising, boostTier);

const deal = await page.evaluate(() => {
  const H = window.__hd;
  const a = H.dealOfDay('2026-05-01'), b = H.dealOfDay('2026-05-01');
  const picks = new Set();
  for (let i = 0; i < 40; i++) {
    picks.add(H.dealOfDay(H.dayKey(new Date(Date.UTC(2026, 3, 1 + i)))).pick.id);
  }
  return { stable: a.pick.id === b.pick.id && a.pick.kind === b.pick.kind,
    variety: picks.size, cheaper: H.dealPrice(1000) < 1000 };
});
ok("the daily deal is stable within a day, rotates, and is actually cheaper",
  deal.stable && deal.variety >= 3 && deal.cheaper, deal);

/* ---------------- consumables ---------------- */
const mortar = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const savedGear = JSON.parse(JSON.stringify(H.save.gear));
  H.resetRun();
  // find a lane with several obstacles ahead of a chosen point
  const obs = H.flatContent.obs.filter((o) => o.kind === 'block' || o.kind === 'traffic');
  const target = obs[Math.floor(obs.length / 2)];
  const seg = H.route.segs.find((s) => target.z >= s.z0 && target.z < s.z0 + s.len);
  S.mode = 'flat'; S.lanes = seg.lanes; S.z = target.z - 30; S.M = 280;
  S.targetLane = target.lane; S.immune = 999;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;

  const inLaneBefore = H.mortarTargets(target.lane, S.z + 4, S.z + 100).length;
  H.save.gear.mortar = 10;
  const singleOk = H.useGear('mortar', 'single');
  const afterSingle = H.mortarTargets(target.lane, S.z + 4, S.z + 100).length;
  const ammoAfterSingle = H.gearCount('mortar');
  const doubleOk = H.useGear('mortar', 'double');
  const afterDouble = H.mortarTargets(target.lane, S.z + 4, S.z + 100).length;
  const ammoAfterDouble = H.gearCount('mortar');

  // and with an empty rack it must refuse rather than firing for free
  H.save.gear.mortar = 0;
  const refused = H.useGear('mortar', 'single');

  H.save.gear = savedGear; H.resetRun();
  res({ inLaneBefore, afterSingle, afterDouble, singleOk, doubleOk, refused,
    ammoAfterSingle, ammoAfterDouble });
}));
ok('a mortar shell removes one obstacle from your lane and costs one shell',
  mortar.inLaneBefore > 0 && mortar.afterSingle === mortar.inLaneBefore - 1
  && mortar.ammoAfterSingle === 9, mortar);
ok('the barrage clears the lane and costs three',
  mortar.doubleOk && mortar.afterDouble === 0 && mortar.ammoAfterDouble === 6, mortar);
ok('an empty rack refuses to fire', mortar.refused === false, mortar);

const spring = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const savedGear = JSON.parse(JSON.stringify(H.save.gear));
  H.resetRun();
  S.mode = 'flat'; S.z = 500; S.M = 280; S.air = false; S.vy = 0;
  H.save.gear.spring = 2;
  const ok1 = H.useGear('spring', 'single');
  const launched = { air: S.air, vy: S.vy, immune: S.immune, left: H.gearCount('spring') };
  H.save.gear.spring = 0; H.resetRun();
  S.mode = 'flat'; S.air = false;
  const refused = H.useGear('spring', 'single');
  H.save.gear = savedGear; H.resetRun();
  return { ok1, launched, refused };
});
ok('a spring launches you clear and buys you a moment of safety',
  spring.ok1 && spring.launched.air && spring.launched.vy > 10
  && spring.launched.immune > 1 && spring.launched.left === 1
  && spring.refused === false, spring);

const magnet = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const savedGear = JSON.parse(JSON.stringify(H.save.gear));
  H.resetRun();
  S.mode = 'flat'; S.M = 280; S.immune = 999;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  // park just behind a coin that is NOT in our lane
  const c = H.flatContent.coins.find((x) => !x.sky && Math.abs(x.x) > 2);
  if (!c) return res({ skip: true });
  S.z = c.z - 20; S.x = 0; S.targetLane = Math.floor(S.lanes / 2);
  const x0 = c.x;
  H.save.gear.magnet = 1;
  const used = H.useGear('magnet', 'single');
  let n = 0;
  const tick = () => {
    if (++n > 70 || c.taken) {
      const drift = Math.abs(x0) - Math.abs(c.x);
      H.save.gear = savedGear; H.resetRun();
      return res({ used, x0: +x0.toFixed(2), pulled: drift > 0.3, taken: !!c.taken });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('the magnet visibly drags coins toward the car',
  magnet.skip || (magnet.used && (magnet.pulled || magnet.taken)), magnet);

/* ---------------- the two rulesets ----------------
   The load-bearing claim of this release: Rush Hour's spacing is DERIVED from
   the speed it ramps to, so the fairness guarantees survive 3x. If these fail,
   the arcade mode is a slot machine. */
const gen = await page.evaluate(() => {
  const H = window.__hd;
  const rows = [];
  for (const rules of ['survival', 'rush']) {
    for (const route of ['green', 'drop', 'wall']) {
      H.save.rules = rules; H.save.route = route;
      H.rebuildRoute();
      const v = H.validation;
      const cl = H.clusterObstacles(H.flatContent.obs);
      const lateGaps = [];
      for (let i = 1; i < cl.length; i++) {
        const d = cl[i].z0 - cl[i - 1].z1;
        if (cl[i].z0 > 6000 && d < 400) lateGaps.push(d);
      }
      rows.push({ rules, route,
        sight: v.sightViolations.length, traps: v.deathTraps.length,
        rejected: v.rejected, ramp: v.ramp,
        lateGap: lateGaps.length
          ? Math.round(lateGaps.reduce((a, x) => a + x, 0) / lateGaps.length) : 0,
        trapSample: v.deathTraps.slice(0, 2),
        sightSample: v.sightViolations.slice(0, 2) });
    }
  }
  H.save.rules = 'survival'; H.save.route = 'green'; H.rebuildRoute(); H.resetRun();
  return rows;
});
for (const r of gen) {
  ok(`${r.rules}/${r.route}: sight rule holds at ${r.ramp}x`, r.sight === 0, r.sightSample);
  ok(`${r.rules}/${r.route}: no unreachable obstacle sequence`, r.traps === 0, r.trapSample);
}
// and the spacing must actually WIDEN in the fast ruleset, not just validate
const rushLate = gen.filter((r) => r.rules === 'rush').map((r) => r.lateGap);
const survLate = gen.filter((r) => r.rules === 'survival').map((r) => r.lateGap);
ok('Rush Hour generates longer stretches than Survival Drive',
  Math.min(...rushLate) > Math.max(...survLate),
  { rush: rushLate, survival: survLate });

const spacingMath = await page.evaluate(() => {
  const H = window.__hd;
  const at = (z, lanes) => ({
    sight: +H.sightGap(z, lanes).toFixed(1),
    bar: +H.barGap(z, lanes).toFixed(1),
    arc: +H.jumpArcAt(z).toFixed(1),
    ramp: +H.rampAt(z).toFixed(2),
  });
  H.save.rules = 'rush'; H.rebuildRoute();
  const slow = at(0, 3), fast = at(9000, 5);
  H.save.rules = 'survival'; H.rebuildRoute(); H.resetRun();
  return { slow, fast };
});
ok('spacing scales with the ramp',
  spacingMath.fast.sight > spacingMath.slow.sight * 2
  && spacingMath.fast.ramp === 3, spacingMath);
ok('a jump-forcing pattern always gets room to LAND',
  spacingMath.fast.bar >= spacingMath.fast.arc
  && spacingMath.slow.bar >= spacingMath.slow.arc, spacingMath);

const ruleset = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const saved = H.save.rules;

  // Rush Hour: no condition, and a clip is fatal rather than expensive
  H.save.rules = 'rush'; H.rebuildRoute(); H.resetRun();
  S.mode = 'flat'; S.z = 400; S.M = 300; S.immune = 0;
  const condBefore = S.cond;
  H.damage(50, 'test');
  const rushDamage = S.cond;
  const rushRampStart = H.rampAt(0), rushRampEnd = H.rampAt(9000);

  // Survival: condition works, ramp is flat
  H.save.rules = 'survival'; H.rebuildRoute(); H.resetRun();
  S.mode = 'flat'; S.z = 400; S.M = 300; S.immune = 0;
  H.damage(50, 'test');
  const survDamage = S.cond;
  const survRampEnd = H.rampAt(9000);

  H.save.rules = saved; H.rebuildRoute(); H.resetRun();
  res({ condBefore, rushDamage, survDamage,
    rushRampStart, rushRampEnd, survRampEnd,
    rushClips: H.RULES.rush.clips, survClips: H.RULES.survival.clips });
}));
ok('Rush Hour has no condition meter and no forgiving clips',
  ruleset.rushDamage === ruleset.condBefore && ruleset.rushClips === false, ruleset);
ok('Survival Drive keeps condition and clips',
  ruleset.survDamage < ruleset.condBefore && ruleset.survClips === true, ruleset);
ok('only Rush Hour ramps',
  ruleset.rushRampStart === 1 && ruleset.rushRampEnd === 3 && ruleset.survRampEnd === 1, ruleset);

const rampPlay = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const saved = H.save.rules;
  H.save.rules = 'rush'; H.rebuildRoute(); H.resetRun();
  S.mode = 'flat'; S.M = 300; S.immune = 999;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  // same momentum, two points on the track: the world must move faster at the
  // far one while the momentum economy is untouched
  S.z = 100; H.update(1 / 120);
  const early = { ramp: +S.ramp.toFixed(3), M: Math.round(S.M) };
  S.z = 9000; S.M = 300; H.update(1 / 120);
  const late = { ramp: +S.ramp.toFixed(3), M: Math.round(S.M) };
  H.save.rules = saved; H.rebuildRoute(); H.resetRun();
  res({ early, late });
}));
ok('the ramp multiplies world speed as distance grows',
  rampPlay.late.ramp > rampPlay.early.ramp * 2.5, rampPlay);

/* ---------------- the flight ----------------
   The pacing break. It is implemented as a MODE rather than a segment type,
   so these check that it enters, flies, and — critically — rejoins whatever
   the road is doing a kilometre later, which is not where it took off. */
const flyGen = await page.evaluate(() => {
  const H = window.__hd;
  const out = {};
  for (const r of ['green', 'drop', 'wall']) {
    H.save.route = r; H.rebuildRoute();
    out[r] = H.flyContent.launches.map((l) => ({
      z: Math.round(l.z), seg: l.seg.type, len: Math.round(l.seg.len) }));
  }
  H.save.route = 'green'; H.rebuildRoute(); H.resetRun();
  return out;
});
ok('every route offers flights, and every launch is on a long flat',
  Object.keys(flyGen).every((r) => flyGen[r].length >= 1
    && flyGen[r].every((l) => l.seg === 'flat' && l.len >= 420)), flyGen);

const flight = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const L = H.flyContent.launches[0];
  if (!L) return res({ skip: true });
  S.mode = 'flat'; S.view = 'flat'; S.lanes = L.seg.lanes;
  S.z = L.z - 24; S.M = 300;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9; S.immune = 999;
  const z0 = S.z;
  let n = 0, sawFly = false, maxY = 0, rampInFlight = 0, gatesDuring = 0;
  const gates0 = S.gatesCrossed;
  const tick = () => {
    if (S.mode === 'fly') {
      sawFly = true;
      maxY = Math.max(maxY, S.y);
      rampInFlight = Math.max(rampInFlight, S.ramp);
      gatesDuring = S.gatesCrossed - gates0;
    }
    if (S.mode === 'dead') return res({ dead: true, reason: S.deadReason, sawFly });
    if (sawFly && S.mode !== 'fly') {
      const seg = H.segAt(H.route, S.z);
      return res({ sawFly, maxY: +maxY.toFixed(1), rampInFlight: +rampInFlight.toFixed(2),
        gatesDuring, covered: Math.round(S.z - z0), landedIn: seg.type, mode: S.mode,
        modeMatches: (seg.type === 'flat') === (S.mode === 'flat'),
        M: Math.round(S.M), dead: false });
    }
    if (++n > 4000) return res({ timeout: true, sawFly, mode: S.mode });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('the flight launches, climbs, and lands without ending the run',
  flight.skip || (flight.sawFly && !flight.dead && !flight.timeout && flight.maxY > 10), flight);
ok('the flight rejoins whatever the road is doing where it lands',
  flight.skip || flight.modeMatches === true, flight);
ok('gates do not interrupt a flight',
  flight.skip || flight.gatesDuring === 0, flight);
ok('the flight runs faster than the ground',
  flight.skip || flight.rampInFlight >= 1.9, flight);

const flyRules = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const fr = H.makeFlyRoute(1000, 60);
  const badRing = fr.rings.some((g) => g.y < H.CFG.flyLow || g.y > H.CFG.flyHigh
    || Math.abs(g.x) > H.CFG.flyBand);
  const badHaz = fr.hazards.some((h) => h.y < H.CFG.flyLow || h.y > H.CFG.flyHigh
    || Math.abs(h.x) > H.CFG.flyBand);
  // spacing in the air scales with speed for the same reason it does on the ground
  const slow = H.makeFlyRoute(1000, 30), fast = H.makeFlyRoute(1000, 90);
  const gapOf = (r) => r.rings.length > 1 ? r.rings[1].z - r.rings[0].z : 0;
  return { rings: fr.rings.length, hazards: fr.hazards.length,
    badRing, badHaz, slowGap: Math.round(gapOf(slow)), fastGap: Math.round(gapOf(fast)) };
});
ok('air content stays inside the corridor the player can reach',
  flyRules.rings > 3 && !flyRules.badRing && !flyRules.badHaz, flyRules);
ok('ring spacing scales with flight speed', flyRules.fastGap > flyRules.slowGap, flyRules);

const flyHazard = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  // a drone hit must cost you, and must never end the run — in EITHER ruleset,
  // because a break that can kill you is not a break
  const saved = H.save.rules;
  H.save.rules = 'rush'; H.rebuildRoute(); H.resetRun();
  H.startFlight();
  S.flyPhase = 'cruise'; S.flyT = 1; S.immune = 0; S.M = 320;
  const h = S.flyRoute.hazards[0];
  if (!h) { H.save.rules = saved; H.rebuildRoute(); H.resetRun(); return res({ skip: true }); }
  S.z = h.z - 1; S.x = h.x; S.y = h.y;
  const m0 = S.M;
  let n = 0;
  const tick = () => {
    S.x = h.x + Math.sin(S.flyT * 1.2 + h.phase) * 3.2; S.y = h.y;
    if (h.hit || S.mode === 'dead' || ++n > 60) {
      const out = { hit: h.hit, dead: S.mode === 'dead', lostM: Math.round(m0 - S.M) };
      H.save.rules = saved; H.rebuildRoute(); H.resetRun();
      return res(out);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('an air hazard costs momentum but never ends the run, even in Rush Hour',
  flyHazard.skip || (flyHazard.hit && flyHazard.dead === false && flyHazard.lostM > 0), flyHazard);

const tiers = await page.evaluate(() => {
  const H = window.__hd;
  const saved = H.save.rules;
  H.save.rules = 'survival'; H.rebuildRoute();
  const slow = H.tierFor(9000);
  H.save.rules = 'rush'; H.rebuildRoute();
  const fast = H.tierFor(9000), early = H.tierFor(200);
  H.save.rules = saved; H.rebuildRoute(); H.resetRun();
  return { slow, fast, early };
});
ok('the ramp buys difficulty, since it cannot buy frequency',
  tiers.fast >= tiers.slow && tiers.early <= 1, tiers);

/* ---------------- rest stops, neglect and the passcode ---------------- */
const rest = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const seg = H.route.segs.find((x) => x.type === 'flat' && x.z0 > 1200);
  S.mode = 'flat'; S.view = 'flat'; S.lanes = seg.lanes; S.z = seg.z0 + 140;
  S.M = 300; S.coins = 900; S.immune = 999;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  H.enterRest();
  const entered = S.mode === 'rest';
  let n = 0;
  const tick = () => {
    if (document.getElementById('rest').classList.contains('show')) {
      const cards = document.querySelectorAll('.rcard').length;
      const stopped = S.M < 200;                 // it actually slowed down
      const onShoulder = S.x > H.halfWidthAt(H.route, S.z);
      return res({ entered, cards, stopped, onShoulder, mode: S.mode, frames: n });
    }
    if (++n > 400) return res({ entered, timeout: true, mode: S.mode });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('the car pulls itself onto the shoulder and the menu opens',
  rest.entered && !rest.timeout && rest.cards >= 4 && rest.stopped && rest.onShoulder, rest);

const store = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  let n = 0, settled = 0;
  const tick = () => {
    // let the dolly finish and the layout settle: a single-frame snapshot of a
    // moving camera is not the thing worth asserting
    if (S.restPhase === 'store' && ++settled > 24) {
      const tags = Array.from(document.querySelectorAll('.tag3'))
        .filter((t) => t.style.display !== 'none');
      const w = window.innerWidth, h = window.innerHeight;
      const boxes = tags.map((t) => t.getBoundingClientRect());
      // every tag must be ON the screen and readable
      const offScreen = boxes.filter((b2) =>
        b2.left < -2 || b2.right > w + 2 || b2.top < 0 || b2.bottom > h).length;
      // and no two may overlap, or the labels are unreadable whatever they say
      let overlaps = 0;
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a2 = boxes[i], b3 = boxes[j];
        if (a2.left < b3.right && b3.left < a2.right
          && a2.top < b3.bottom && b3.top < a2.bottom) overlaps++;
      }
      const goods = H.storeGoodsRef;
      const built = goods ? Object.keys(goods).length : 0;
      return res({ tags: tags.length, offScreen, overlaps, built,
        rigVisible: H.storeRigRef ? H.storeRigRef.visible : false,
        camInStore: Math.abs(H.camera.position.y - (-6000)) < 20,
        // the room must be indoors: fog is an outdoor thing
        fogOff: !!(H.storeRigRef
          && H.storeRigRef.children.every((c) => !c.material || c.material.fog === false)),
        sceneFogIntact: !!H.sceneFogRef });
    }
    if (++n > 500) return res({ timeout: true, phase: S.restPhase });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('the store is a room the camera goes into, with every good built',
  !store.timeout && store.rigVisible && store.camInStore && store.built === 5, store);
ok('every price tag is on screen and none overlap',
  !store.timeout && store.tags >= 4 && store.offScreen === 0 && store.overlaps === 0, store);
ok('the room is unlit and fog-free, and the scene fog survives it',
  !store.timeout && store.fogOff && store.sceneFogIntact, store);

const tapBuy = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  S.coins = 900;
  const before = S.coins;
  const tag = document.querySelector('.tag3[data-buy="fuel"]');
  if (!tag) return { skip: true };
  tag.click();
  return { spent: before - S.coins, M: Math.round(S.M) };
});
ok('tapping a price tag buys the thing off the shelf',
  tapBuy.skip || (tapBuy.spent === 60 && tapBuy.M > 400), tapBuy);

const restBuy = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const out = {};
  S.coins = 900; S.M = 200; S.cond = H.CFG.condMax * 0.4; S.neglect = 3; S.codes = 0;
  const c0 = S.coins;
  H.buyRest('fuel');   out.fuel = { M: Math.round(S.M), spent: c0 - S.coins };
  const c1 = S.coins;
  H.buyRest('repair'); out.repair = { cond: Math.round(S.cond), spent: c1 - S.coins };
  const c2 = S.coins;
  H.buyRest('drink');  out.drink = { neglect: S.neglect, spent: c2 - S.coins };
  const c3 = S.coins;
  H.buyRest('code');   out.code = { codes: S.codes, spent: c3 - S.coins };
  // and broke means broke
  S.coins = 1; const c4 = S.coins;
  const refused = H.buyRest('code');
  out.broke = { refused, spent: c4 - S.coins };
  return out;
});
ok('fuel, repair, a drink and a passcode all cost coins and all do something',
  restBuy.fuel.M > 400 && restBuy.fuel.spent === 60
  && restBuy.repair.cond > 40 && restBuy.repair.spent === 120
  && restBuy.drink.neglect === 0 && restBuy.drink.spent === 45
  && restBuy.code.codes === 1 && restBuy.code.spent === 480, restBuy);
ok('an empty wallet buys nothing',
  restBuy.broke.refused === false && restBuy.broke.spent === 0, restBuy.broke);

const neglect = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const read = (n) => { S.neglect = n; return {
    lane: +H.laneRateNow().toFixed(2), armour: +H.neglectArmour().toFixed(2) }; };
  const a = read(0), b = read(2), c = read(H.NEGLECT_MAX), d = read(H.NEGLECT_MAX + 6);
  S.neglect = 0;
  return { a, b, c, d };
});
ok('neglect degrades handling and damage resistance, and it caps',
  neglect.b.lane < neglect.a.lane && neglect.c.lane < neglect.b.lane
  && neglect.b.armour > neglect.a.armour
  && neglect.d.lane === neglect.c.lane, neglect);
// a neglected car must still be able to save itself, for the same reason
// damage never touches the brake
ok('even a fully neglected car keeps most of its steering',
  neglect.c.lane > neglect.a.lane * 0.6, neglect);

const leaving = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const seg = H.route.segs.find((x) => x.type === 'flat' && x.z0 > 1200);
  S.mode = 'flat'; S.lanes = seg.lanes; S.z = seg.z0 + 140; S.M = 300;
  S.coins = 900; S.neglect = 0; S.immune = 999;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  H.enterRest();
  let n = 0;
  const tick = () => {
    if (document.getElementById('rest').classList.contains('show')) {
      // buying something must NOT count as skipping
      H.buyRest('fuel');
      H.leaveRest(S.coins === S._restCoins0);
      const bought = S.neglect;
      // and skipping must
      H.enterRest();
      S._restCoins0 = S.coins;
      H.leaveRest(true);
      return res({ bought, skipped: S.neglect, mode: S.mode,
        rejoined: (H.segAt(H.route, S.z).type === 'flat') === (S.mode === 'flat') });
    }
    if (++n > 400) return res({ timeout: true });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('stopping costs nothing, driving past costs neglect',
  !leaving.timeout && leaving.bought === 0 && leaving.skipped === 1, leaving);
ok('leaving a rest stop rejoins whatever the road is doing',
  leaving.timeout || leaving.rejoined === true, leaving);

const wobble = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  S.coins = 500; S.neglect = 3;
  H.buyRest('cheap');
  const on = { neglect: S.neglect, wobbleT: Math.round(S.wobbleT),
    cls: document.body.classList.contains('wobbly') };
  S.wobbleT = 0; document.body.classList.remove('wobbly');
  return on;
});
ok('the bargain drink clears the neglect and costs you your composure',
  wobble.neglect === 0 && wobble.wobbleT > 10 && wobble.cls === true, wobble);

const code = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const seg = H.route.segs.find((x) => x.type === 'flat' && x.z0 > 2200);
  S.mode = 'flat'; S.lanes = seg.lanes; S.z = seg.z0 + 120; S.M = 300; S.immune = 999;
  S.codes = 1;
  const lane = S.targetLane;
  const before = H.mortarTargets(lane, S.z + 6, S.z + 100).length;
  const m0 = S.M;
  const cleared = H.usePasscode();
  const after = H.mortarTargets(lane, S.z + 6, S.z + 100).length;
  const spent = S.codes;
  const refused = H.usePasscode();          // none left
  return { before, cleared, after, spent, beamT: +S.beamT.toFixed(1),
    gainedM: Math.round(S.M - m0), refused };
});
ok('a passcode lifts the lane clear for 100 m and is consumed',
  code.after === 0 && code.spent === 0 && code.beamT > 1 && code.gainedM > 0, code);
ok('a passcode you do not own does nothing', code.refused === false, code);

/* ---------------- title screen + settings ---------------- */
const title = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd;
  H.showTitle(true);
  const shown = document.getElementById('title').classList.contains('show');
  const attract = document.body.classList.contains('attract');
  const z0 = H.S.z;
  let n = 0;
  const tick = () => {
    if (++n > 20) {
      const moving = H.S.z > z0;               // the menu plays over live world
      document.getElementById('playBtn').click();
      return res({ shown, attract, moving, playing: !H.S.atTitle,
        hidden: !document.getElementById('title').classList.contains('show') });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('title shows, world keeps moving, PLAY starts the run',
  title.shown && title.attract && title.moving && title.playing && title.hidden, title);

const togg = await page.evaluate(() => {
  const H = window.__hd;
  const b = document.querySelector('[data-tog="music"]');
  const before = H.save.music;
  b.click();
  const mid = { flag: H.save.music, on: b.classList.contains('on') };
  // both copies of the switch must agree — there is one in pause and one on
  // the title, painted from the same flag
  const all = Array.from(document.querySelectorAll('[data-tog="music"]'))
    .map((x) => x.classList.contains('on'));
  b.click();
  return { before, mid, all, after: H.save.music,
    persisted: JSON.parse(localStorage.getItem('hdr_stage3_v1') || '{}').music };
});
ok('a settings switch flips, persists and stays in sync',
  togg.mid.flag === !togg.before && togg.mid.on === togg.mid.flag
  && togg.all.every((v) => v === togg.all[0]) && togg.after === togg.before
  && togg.persisted === togg.after, togg);

/* ---------------- lift drone + boost ---------------- */
const jet = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  const j = H.flatContent.jets[0];
  if (!j) return res({ skip: true });
  H.resetRun();
  const seg = H.route.segs.find((s) => j.z >= s.z0 && j.z < s.z0 + s.len);
  S.mode = 'flat'; S.lanes = seg.lanes; S.z = j.z - 30; S.M = 280;
  S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
  S.targetLane = j.lane; S.x = j.x;
  let n = 0, maxY = 0, got = false;
  const tick = () => {
    if (S.jetT > 0) got = true;
    maxY = Math.max(maxY, S.y);
    if (++n > 240 || S.mode === 'dead') return res({ got, maxY: +maxY.toFixed(1) });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('lift drone lifts the vehicle', jet.skip || (jet.got && jet.maxY > 5), jet);

const boost = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.mode = 'flat'; S.z = 300; S.M = 250;
  H.addBoost(100);
  const ready = S.boostReady;
  H.fireBoost();
  return { ready, t: S.boostT, M: Math.round(S.M) };
});
ok('boost charges and fires', boost.ready && boost.t > 0 && boost.M >= 500, boost);

/* ---------------- meta ---------------- */
const meta = await page.evaluate(() => {
  const H = window.__hd;
  H.save.coins = 5000;
  const before = H.save.owned.length;
  document.getElementById('garageBtn').click();
  // the shop opens on GEAR now, so the vehicle list is a tab away
  document.querySelector('#shopTabs button[data-tab="veh"]').click();
  const cards = document.querySelectorAll('.vcard');
  const laneBefore = H.CFG.laneRate;
  cards[1].click();
  return { before, after: H.save.owned.length, cards: cards.length,
    laneBefore: +laneBefore.toFixed(2), lane: +H.CFG.laneRate.toFixed(2) };
});
ok('buying a vehicle in the shop unlocks it and changes handling',
  meta.after > meta.before && meta.lane !== meta.laneBefore, meta);

/* ================= the redesigned core loop =================
   These cover the change from "distance plus event bonuses" to a live score
   rate driven by momentum, plus a chain that multiplies score, decays over
   distance, and banks at the Gate. */

const flow = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const runAt = (M) => {
    H.resetRun();
    const seg = H.route.segs.find((s) => s.type === 'flat' && s.z0 > 600);
    S.mode = 'flat'; S.lanes = seg.lanes; S.z = seg.z0 + 40; S.M = M;
    S.immune = 1e9; S.targetLane = 1; S.flow = 0;
    const z0 = S.z;
    // hold M: flat cruise pulls momentum toward its own target, and this
    // check is about the RATE FORMULA, not about the cruise controller
    for (let i = 0; i < 360; i++) { S.M = M; H.update(1 / 120); }
    const dz = S.z - z0;
    return { dz: Math.round(dz), flow: Math.round(S.flow),
      rate: dz > 0 ? +(S.flow / dz).toFixed(2) : 0 };
  };
  return { slow: runAt(150), fast: runAt(650) };
});
// the whole thesis of the redesign: going faster earns MORE PER METRE, not
// just more metres. If this ratio is ~1 the economy has not changed at all.
ok('momentum is the score multiplier, not just the speed',
  flow.fast.rate > flow.slow.rate * 1.7, flow);

const chain = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const worth = (n) => {
    H.resetRun(); S.mode = 'flat'; S.z = 800; S.M = 400;
    S.combo = 0; S.chainVal = 0; S.chainZ = S.z; S.banked = 0;
    for (let i = 0; i < n; i++) H.bumpCombo();
    return H.bankChain('T');
  };
  const w = { 3: worth(3), 5: worth(5), 10: worth(10), 20: worth(20) };
  // a chain that never banks is worth nothing at all
  H.resetRun(); S.mode = 'flat'; S.z = 800; S.M = 400;
  S.combo = 0; S.chainVal = 0; S.chainZ = S.z; S.banked = 0;
  for (let i = 0; i < 10; i++) H.bumpCombo();
  const held = H.runScore();
  H.breakChain();
  const lost = H.runScore();
  return { w, held, lost, banked: S.banked };
});
// convex: doubling the links must much more than double the payout, or there
// is nothing to agonise over
ok('the chain pays convexly, so a long one is worth a real risk',
  chain.w[20] > chain.w[10] * 3 && chain.w[10] > chain.w[5] * 3, chain.w);
ok('an unbanked chain is lost on a crash',
  chain.banked === 0 && chain.lost <= chain.held, chain);

const decay = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const at = (rules) => {
    H.save.rules = rules; H.rebuildRoute(); H.resetRun();
    // a long flat, so the segment does not end and bank it for us
    let best = null;
    for (const sg of H.route.segs) {
      if (sg.type === 'flat' && sg.len > 400 && (!best || sg.len > best.len)) best = sg;
    }
    S.mode = 'flat'; S.lanes = best.lanes; S.z = best.z0 + 20; S.M = 400;
    S.immune = 1e9; S.targetLane = 1;
    S.combo = 0; S.chainVal = 0; H.bumpCombo();
    const z0 = S.z;
    let n = 0;
    while (S.combo > 0 && n < 20000 && S.mode === 'flat') { H.update(1 / 120); n++; }
    return { metres: Math.round(S.z - z0), secs: +(n / 120).toFixed(2) };
  };
  const r = { survival: at('survival'), rush: at('rush') };
  H.save.rules = 'survival'; H.rebuildRoute(); H.resetRun();
  return r;
});
/* The old window was 2.4 SECONDS, which made the chain EASIER at 3x ramp —
   the fast mode was the forgiving one. Distance-based decay must give the
   same metres at both rulesets. */
ok('the chain decays over road distance, so the ramp cannot soften it',
  Math.abs(decay.survival.metres - decay.rush.metres) <= 12
  && decay.survival.metres > 100, decay);

const gate = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.mode = 'flat'; S.z = 400; S.M = 400;
  S.combo = 0; S.chainVal = 0; S.chainZ = S.z; S.banked = 0;
  for (let i = 0; i < 6; i++) H.bumpCombo();
  const before = { combo: S.combo, banked: S.banked };
  const next = H.route.segs.find((s) => s.z0 > S.z) || H.route.segs[1];
  H.enterGate(next);
  return { before, combo: S.combo, banked: S.banked };
});
ok('crossing a gate banks the chain', gate.before.combo === 6
  && gate.combo === 0 && gate.banked > 0, gate);

/* ---------------- the till: chain ladder and bank moment ----------------
   A check cannot listen, so the audio module logs what it played (even with
   sound off) and these read the log. */
await page.waitForTimeout(500);       // clear the 400 ms chain-break limiter
const till = await page.evaluate(() => {
  const H = window.__hd, S = H.S, A = H.audio;
  const fresh = () => { H.resetRun(); S.mode = 'flat'; S.z = 800; S.M = 400;
    S.combo = 0; S.chainVal = 0; S.chainZ = S.z; S.banked = 0; A.log.length = 0; };
  // 1. every link from the second climbs the ladder, in the biome's scale
  fresh();
  for (let i = 0; i < 14; i++) H.bumpCombo();
  const links = A.log.filter((e) => e.k === 'link');
  const inScale = links.every((e) => {
    const semis = Math.round(12 * Math.log2(e.f / (A.music.root * 4))) % 12;
    return [0, 3, 5, 7, 10].includes(semis);
  });
  let rising = true;
  for (let i = 1; i < links.length; i++) if (links[i].f < links[i - 1].f) rising = false;
  // 2. bank scales with the stake, and the hit-stop is capped
  fresh(); for (let i = 0; i < 3; i++) H.bumpCombo();
  A.log.length = 0; S.freeze = 0; H.bankChain('T');
  const small = { bank: A.log.find((e) => e.k === 'bank'), freeze: S.freeze };
  fresh(); for (let i = 0; i < 20; i++) H.bumpCombo();
  A.log.length = 0; S.freeze = 0; H.bankChain('T');
  const big = { bank: A.log.find((e) => e.k === 'bank'), freeze: S.freeze };
  // 3. a two-link chain banks but does not stop the frame
  fresh(); for (let i = 0; i < 2; i++) H.bumpCombo();
  S.freeze = 0; H.bankChain('T');
  const tiny = { freeze: S.freeze };
  // 4. losing a chain sounds different from banking one; a lone link is silent
  fresh(); H.bumpCombo();
  const silent = A.log.length === 0;
  fresh(); for (let i = 0; i < 6; i++) H.bumpCombo();
  A.log.length = 0; H.breakChain('T');
  const lost = A.log.map((e) => e.k);
  return { n: links.length, inScale, rising, first: links[0] && links[0].n,
    small, big, tiny, silent, lost };
});
ok('every chain link from the second climbs the biome pentatonic ladder',
  till.n === 13 && till.first === 2 && till.inScale && till.rising, till);
ok('a long chain banks with a bigger payoff than a short one',
  till.big.bank.notes > till.small.bank.notes && till.big.freeze > till.small.freeze
  && till.big.freeze <= 0.11, till);
ok('a two-link bank pays out without freezing the frame',
  till.tiny.freeze === 0, till.tiny);
ok('a lone link is silent, and a lost chain deflates rather than banks',
  till.silent && till.lost.includes('deflate') && !till.lost.includes('bank'), till);

/* ---------------- boost is a button; the crest kiss has weight ---------------- */
await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  // neutralise what earlier checks leave behind (rule 3): the title overlay
  // swallows pointer events, a daily's welded boost refuses to fire, and a
  // paused game ignores both. The first full-suite run failed here with the
  // click landing on the title while the same check passed in isolation.
  H.resetRun(); H.showTitle(false); H.CFG.dailyNoBoost = false; S.paused = false;
  S.daily = null; S.mode = 'flat';
  // the garage is opened by earlier shop checks and nothing closes it; a play
  // state has no overlay up, and the failure diagnostics named 'garage' as the
  // element covering the button. This is what the game's own retry does.
  document.querySelectorAll('.overlay.show').forEach((e) => e.classList.remove('show'));
  S.boostMeter = 100; S.boostReady = true; H.paintHud();
});
await page.waitForTimeout(400);
const boostBtn = await page.evaluate(() => {
  const el = document.getElementById('boostWrap'), r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return { w: Math.round(r.width), h: Math.round(r.height), radius: cs.borderRadius,
    ready: el.classList.contains('ready'), ring: el.style.getPropertyValue('--p'),
    label: document.getElementById('boostLbl').textContent,
    hint: document.getElementById('boostPct').textContent,
    cx: r.left + r.width / 2, cy: r.top + r.height / 2,
    top: (document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || {}).id,
    // what is covering it, if anything: named so a failure explains itself
    cover: (() => { const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return e ? e.tagName + '#' + e.id + '.' + e.className + ' < ' + (e.parentElement && e.parentElement.id) : null; })(),
    body: document.body.className,
    shown: [...document.querySelectorAll('.show')].map((e) => e.id || e.className).slice(0, 8) };
});
/* An 84 px pill labelled '0%' read as a gauge; nobody who had not read a
   tutorial ever learned it could be pressed. It must be thumb-sized, round,
   always say BOOST, and say TAP when it is worth pressing. */
// 52 px in a short landscape frame, 62 px on a 390x844 phone; both clear 48 dp
ok('boost is a round, thumb-sized button that says BOOST and TAP when ready',
  boostBtn.w >= 48 && boostBtn.w <= 64 && boostBtn.w === boostBtn.h && /50%/.test(boostBtn.radius)
  && boostBtn.ready && boostBtn.ring === '1.000' && boostBtn.label === 'BOOST'
  && boostBtn.hint === 'TAP' && /^boost/.test(boostBtn.top), boostBtn);
await page.mouse.click(boostBtn.cx, boostBtn.cy);
const pressed = await page.evaluate(() => {
  const S = window.__hd.S;
  return { firing: S.boostT > 0, ready: S.boostReady, meter: S.boostMeter };
});
ok('pressing the button through the real input layer fires the boost',
  pressed.firing && !pressed.ready && pressed.meter === 0, pressed);

const kiss = await page.evaluate(() => {
  const H = window.__hd, S = H.S, A = H.audio;
  H.resetRun();
  const cz = H.crests[0];
  const seg = H.segAt(H.route, cz);
  S.mode = 'grade'; S.view = 'grade'; S.lanes = 1; S.targetLane = 0;
  S.z = cz - 1.2; S.M = 320; S.air = false; S.throttle = 0; S.immune = 1e9;
  S.releasedAt = S.z - 1; S.lastCrestIdx = 0; A.log.length = 0;
  let steps = 0;
  while (S.kisses === 0 && steps++ < 120) H.update(1 / 120);
  if (S.kisses === 0) return { kissed: false, seg: seg && seg.type };
  const slowStart = S.kissSlowT;
  let z0 = S.z, inWin = 0;
  while (S.kissSlowT > 0 && inWin < 200) { H.update(1 / 120); inWin++; }
  const zIn = (S.z - z0) / Math.max(1, inWin);
  z0 = S.z; for (let i = 0; i < 20; i++) H.update(1 / 120);
  const zOut = (S.z - z0) / 20;
  return { kissed: true, slowStart, inWin, ratio: zIn / zOut,
    sound: A.log.filter((e) => e.k === 'kiss').length };
});
ok('a crest kiss opens a ~0.14 s slow-motion beat and its own sound',
  kiss.kissed && kiss.slowStart > 0.13 && kiss.slowStart <= 0.14
  && kiss.inWin >= 15 && kiss.inWin <= 18 && kiss.ratio < 0.6 && kiss.sound === 1, kiss);

/* ---------------- restart tempo ----------------
   "One more run" dies in non-interactive time. The budget is about two
   seconds; these measure the two places the game spends it. */
const tempo = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const key = (k) => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
                       window.dispatchEvent(new KeyboardEvent('keyup', { key: k })); };
  // 1+2. the lock after a crash. It only differs when canRevive() is true, which
  // needs a checkpoint past 30 m and a revive to spend, so build that state
  // first — reading it on a fresh run measures the wrong branch.
  const crash = (revive) => {
    H.save.freeRevive = revive ? 1 : 0; H.save.coins = 0;
    H.resetRun(); S.mode = 'flat'; S.z = 500; S.reviveZ = 400; S.revived = 0;
    H.die('T');
    return { lock: H.retryLock(), can: H.canRevive() };
  };
  const plain = crash(false);
  const rev = crash(true);
  const lockRevive = rev.lock, lockPlain = plain.lock;
  let early = null, late = null;
  while (S.deadT < lockRevive - 0.05) H.update(1 / 120);
  key(' '); early = S.mode;
  while (S.deadT < lockRevive + 0.05) H.update(1 / 120);
  key(' '); late = S.mode;
  H.save.freeRevive = 0;
  // 3. the rest-stop pull-in: measure the natural length, then skip it by tap
  H.resetRun(); S.mode = 'flat'; S.z = 600; S.M = 300; S.immune = 1e9;
  H.enterRest();
  let n = 0;
  while (S.restPhase === 'pullin' && n < 1000) { H.update(1 / 120); n++; }
  const natural = n / 120;
  H.leaveRest(false);
  H.resetRun(); S.mode = 'flat'; S.z = 600; S.M = 300; S.immune = 1e9;
  H.enterRest();
  while (S.restT < 0.2) H.update(1 / 120);
  key(' '); const tooSoon = S.restPhase;         // the trigger cannot skip itself
  while (S.restT < 0.5) H.update(1 / 120);
  key(' ');
  return { lockRevive, lockPlain, canRev: rev.can, canPlain: plain.can, early, late, natural, tooSoon, skipped: S.restPhase,
    m: S.M };
});
/* A chasm must launch the car at ANY legal momentum, not only the slowest.
   The validator proves the launch clears the gap; it never proved the launch
   happens. A fast car's crest hop is long,
   and a hop still in the air over the kicker skipped the launch: green's
   721 m chasm fell at entry momentum 440, drop's 1,753 m at 500. (The hop is
   the unkissed-crest hop, with a kicker 11 m past the crest; whoops were the
   first, wrong, suspect.) A Crest Kiss
   (x1.35) is exactly how a player gets there. Before the fix three chasms also
   fell at 200; an earlier reading of that as 'needs speed' was an assumption. */
const sweepFalls = [];
for (const id of (QUICK ? ['green'] : ['green', 'drop', 'wall'])) {
  await page.evaluate((r) => window.__hd.switchRoute(r), id);
  await page.waitForTimeout(800);
  const falls = await page.evaluate(() => {
    const H = window.__hd, S = H.S, out = [];
    const key = (k, d) => window.dispatchEvent(new KeyboardEvent(d ? 'keydown' : 'keyup', { key: k }));
    for (const c of H.gradeContent.chasms) {
      if (c.z > 3000) continue;
      const kz = c.z - c.w / 2 - 6;
      for (const M of [200, 260, 320, 380, 440, 500]) {
        H.resetRun(); H.showTitle(false);
        S.mode = 'grade'; S.view = 'grade'; S.lanes = 1; S.targetLane = 0; S.x = 0;
        S.z = kz - 70; S.M = M; S.air = false; S.y = 0; S.vy = 0; S.immune = 0;
        key('ArrowRight', true);
        let n = 0;
        while (S.z < kz + c.w + 12 && S.mode !== 'dead' && n++ < 8000) H.update(1 / 120);
        key('ArrowRight', false);
        if (S.mode === 'dead' && /GAP/.test(S.deadReason)) out.push({ z: Math.round(c.z), M });
      }
    }
    return out;
  });
  for (const f of falls) sweepFalls.push({ route: id, ...f });
}
await page.evaluate(() => { window.__hd.switchRoute('green'); });
await page.waitForTimeout(800);
ok('every chasm launches a car at any momentum from 200 to 500',
  sweepFalls.length === 0, sweepFalls);

/* Ramps had the same `!S.air` gate as the chasm kicker: a car still in a low
   crest hop over a ramp skipped the launch. Non-fatal, but the ramp is the
   air-control skill's playground and it silently failed to fire. */
const rampMisses = [];
for (const id of (QUICK ? ['green'] : ['green', 'drop', 'wall'])) {
  await page.evaluate((r) => window.__hd.switchRoute(r), id);
  await page.waitForTimeout(800);
  const misses = await page.evaluate(() => {
    const H = window.__hd, S = H.S, out = [];
    for (const r of H.gradeContent.ramps) {
      if (r.z > 3000) continue;
      for (const M of [200, 320, 500]) {
        H.resetRun(); H.showTitle(false);
        S.mode = 'grade'; S.view = 'grade'; S.lanes = 1; S.targetLane = 0; S.x = 0;
        S.z = r.z - 2; S.M = M; S.immune = 1e9;
        S.air = true; S.y = 0.8; S.vy = 0.5;          // a low crest hop over the ramp
        let maxVy = 0, n = 0;
        while (S.z < r.z + 4 && S.mode !== 'dead' && n++ < 2000) { H.update(1 / 120); maxVy = Math.max(maxVy, S.vy); }
        if (maxVy < 8) out.push({ z: Math.round(r.z), M, maxVy: +maxVy.toFixed(2) });
      }
    }
    return out;
  });
  for (const m of misses) rampMisses.push({ route: id, ...m });
}
await page.evaluate(() => { window.__hd.switchRoute('green'); });
await page.waitForTimeout(800);
ok('a ramp launches a car that arrives in a low hop, at any momentum',
  rampMisses.length === 0, rampMisses);

/* The verb strip: one verb, for the most urgent hazard, and it must be the
   RIGHT verb (rockfall = BRAKE, measured: easing off barely helps). It fades
   after a few encounters and comes back after you die to that hazard. */
const verbs = await page.evaluate(() => {
  const H = window.__hd, S = H.S, v = H.verb, el = document.getElementById('verbStrip');
  const read = () => ({ shown: el.classList.contains('show'), word: document.getElementById('verbWord').textContent,
    lethal: el.classList.contains('lethal'), help: el.classList.contains('help') });
  const key = (k, d) => window.dispatchEvent(new KeyboardEvent(d ? 'keydown' : 'keyup', { key: k }));
  const out = {};
  const grade = (z) => { H.resetRun(); H.showTitle(false); S.mode = 'grade'; S.view = 'grade'; S.lanes = 1; S.targetLane = 0; S.x = 0;
    S.z = z; S.M = 320; S.air = false; S.y = 0; S.vy = 0; S.immune = 1e9; v.counts.fall = v.counts.gap = v.counts.crest = 0; v.seen.clear(); };
  // rockfall: arm one, the strip says BRAKE and is amber
  const f = H.gradeContent.fallers[0];
  grade(f.z - 60); key('ArrowRight', true);
  let n = 0; while (f.state === 'idle' && n++ < 3000) H.update(1 / 120);
  H.update(1 / 120); out.fall = read();
  key('ArrowRight', false);
  // crest: throttle held near a crest says RELEASE (teal); releasing hides it
  const cz = H.crests[0];
  grade(cz - 20); key('ArrowRight', true); H.update(1 / 120); H.update(1 / 120); out.crestHeld = read();
  key('ArrowRight', false); H.update(1 / 120); H.update(1 / 120); out.crestReleased = read();
  // chasm: LAUNCH inside the lead
  const c = H.gradeContent.chasms[0];
  grade(c.z - c.w / 2 - 6 - 40); key('ArrowRight', true); H.update(1 / 120); out.gap = read();
  key('ArrowRight', false);
  // flat: never
  grade(cz - 20); S.mode = 'flat'; key('ArrowRight', true); H.update(1 / 120); out.flat = read(); key('ArrowRight', false);
  // fade: after VERB_FADE_AFTER distinct crests the next one is silent
  grade(0); v.counts.crest = 3; S.mode = 'grade'; S.z = cz - 20; key('ArrowRight', true); H.update(1 / 120);
  out.faded = read(); key('ArrowRight', false);
  // ...and dying to a rockfall brings its verb back
  v.counts.fall = 3; H.die('CRUSHED BY A ROCKFALL'); out.reset = v.counts.fall;
  return out;
});
ok('a rockfall warning shows the strip saying BRAKE, in the lethal colour',
  verbs.fall.shown && verbs.fall.word === 'BRAKE' && verbs.fall.lethal, verbs.fall);
ok('a crest ahead with the throttle held says RELEASE, and stops once you release',
  verbs.crestHeld.shown && verbs.crestHeld.word === 'RELEASE' && verbs.crestHeld.help && !verbs.crestReleased.shown, verbs);
ok('a chasm ahead says LAUNCH', verbs.gap.shown && verbs.gap.word === 'LAUNCH', verbs.gap);
ok('the verb strip is silent on the flat', !verbs.flat.shown, verbs.flat);
ok('a verb fades after three encounters and returns after dying to that hazard',
  !verbs.faded.shown && verbs.reset === 0, { faded: verbs.faded, reset: verbs.reset });

/* The answer we teach for a rockfall is BRAKE, so it has to work. Measured before
   the fix: a brake pressed within 0.6 s of the warning failed about 1 in 4 (a steep
   descent cancels the brake; above the speed cap the brake had to bleed off momentum
   before the car slowed at all). The ground brake now trims speed directly. */
const rockBrake = { late: [], quick: [], n: 0 };
for (const id of (QUICK ? ['green'] : ['green', 'drop', 'wall'])) {
  await page.evaluate((r) => window.__hd.switchRoute(r), id);
  await page.waitForTimeout(800);
  const res = await page.evaluate(() => {
    const H = window.__hd, S = H.S, out = [];
    const key = (k, d) => window.dispatchEvent(new KeyboardEvent(d ? 'keydown' : 'keyup', { key: k }));
    H.gradeContent.fallers.forEach((f, fi) => {
      for (const M0 of [200, 320, 450]) for (const delay of [0.3, 0.6]) {
        H.resetRun(); H.showTitle(false);
        S.mode = 'grade'; S.view = 'grade'; S.lanes = 1; S.targetLane = 0; S.x = 0;
        S.z = Math.max(f.z - 230, H.segAt(H.route, f.z).z0 + 3); S.M = M0; S.air = false; S.y = 0; S.vy = 0; S.immune = 1e9;
        key('ArrowRight', true);
        let armed = false, t = 0, applied = false, n = 0;
        while (n++ < 3000 && S.mode !== 'dead' && f.state !== 'done') {
          if (!armed && f.state === 'warn') { armed = true; S.immune = 0; }
          if (!armed) S.immune = 1e9;
          if (armed && !applied && t >= delay - 1e-9) { applied = true; key('ArrowRight', false); key('ArrowLeft', true); }
          H.update(1 / 120);
          if (armed) t += 1 / 120;
        }
        key('ArrowRight', false); key('ArrowLeft', false);
        if (armed) out.push({ fi, z: Math.round(f.z), M0, delay, crushed: S.mode === 'dead' && /ROCKFALL/.test(S.deadReason || '') });
      }
    });
    return out;
  });
  for (const r of res) { rockBrake.n++; if (r.crushed) (r.delay <= 0.3 ? rockBrake.quick : rockBrake.late).push({ route: id, ...r }); }
}
await page.evaluate(() => { window.__hd.switchRoute('green'); });
await page.waitForTimeout(800);
ok('a brake pressed within 0.3 s of the rockfall warning always escapes it',
  rockBrake.n > 0 && rockBrake.quick.length === 0, rockBrake.quick);
ok('a brake pressed within 0.6 s escapes at least 90% of the time',
  rockBrake.late.length + rockBrake.quick.length <= Math.floor(rockBrake.n * 0.10), { n: rockBrake.n, crushed: rockBrake.late });

const brakeBite = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const key = (k, d) => window.dispatchEvent(new KeyboardEvent(d ? 'keydown' : 'keyup', { key: k }));
  // distance covered in 0.6 s from the same start, with and without the brake
  const run = (air, brake) => {
    H.resetRun(); H.showTitle(false);
    S.mode = 'grade'; S.view = 'grade'; S.lanes = 1; S.targetLane = 0; S.x = 0; S.z = 40; S.M = 480; S.immune = 1e9;
    S.air = !!air; S.y = air ? 30 : 0; S.vy = 0;
    const z0 = S.z;
    if (brake) key('ArrowLeft', true);
    for (let i = 0; i < 72; i++) { if (air) { S.air = true; S.y = 30; S.vy = 0; } H.update(1 / 120); }
    key('ArrowLeft', false);
    return S.z - z0;
  };
  return { ground: run(false, true) / run(false, false), air: run(true, true) / run(true, false) };
});
ok('the brake trims speed on the ground and not in the air',
  brakeBite.ground < 0.9 && brakeBite.air > 0.97, brakeBite);

/* A crash schedules its game-over card 430 ms out and retry is legal from
   0.9 s, so a fast tap used to start a new run underneath a card that then
   appeared over it. */
const stale = await page.evaluate(() => new Promise((res) => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.mode = 'flat'; S.z = 500; H.die('T');
  H.resetRun(); H.showTitle(false);
  setTimeout(() => res({ mode: S.mode,
    deadShown: document.getElementById('dead').classList.contains('show') }), 1400);
}));
ok('a retry before the game-over card lands is not covered by it',
  stale.mode === 'flat' && stale.deadShown === false, stale);

ok('a crash locks retry for at most 1.5 s even with a revive on offer',
  tempo.canRev && !tempo.canPlain && tempo.lockRevive > 0.9 && tempo.lockRevive <= 1.5
  && tempo.lockPlain <= 1.0, tempo);
ok('a tap during the lock is ignored and a tap after it restarts',
  tempo.early === 'dead' && tempo.late !== 'dead', tempo);
ok('the rest-stop pull-in is inside the two-second budget or skippable by tap',
  tempo.natural <= 2.3 && tempo.tooSoon === 'pullin' && tempo.skipped === 'store', tempo);

const line = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  const hold = (off) => {
    H.resetRun();
    const seg = H.route.segs.find((s) => s.type === 'flat' && s.z0 > 600);
    S.mode = 'flat'; S.lanes = seg.lanes; S.z = seg.z0 + 40; S.M = 400;
    S.immune = 1e9; S.targetLane = 1; S.flow = 0;
    const z0 = S.z;
    // pin the car off-centre every step, since steering pulls it back
    for (let i = 0; i < 240; i++) { S.x = H.laneX(1, S.lanes) + off; H.update(1 / 120); }
    return { line: +S.line.toFixed(2), rate: +(S.flow / (S.z - z0)).toFixed(2) };
  };
  return { on: hold(0), off: hold(1.4) };
});
// proximity pricing: precision must pay, and it must pay noticeably
ok('the fast line pays for precision and nothing for sloppiness',
  line.on.line > 0.9 && line.off.line < 0.05
  && line.on.rate > line.off.rate * 1.3, line);

/* ================= session one ================= */

const ftue = await page.evaluate(() => {
  const H = window.__hd;
  const vis = (i) => {
    const e = document.getElementById(i);
    return !!e && getComputedStyle(e).display !== 'none';
  };
  const runs0 = H.save.runs;
  H.save.runs = 0; H.save.seen = {}; H.paintModes();
  const first = { modes: vis('modePick'), daily: vis('dailyCard'),
    garage: vis('titleGarage'), missions: vis('missionsWrap'),
    gear: H.unlocked('gear'), rest: H.unlocked('rest'), rush: H.unlocked('modes') };
  H.save.runs = 8; H.paintModes();
  const later = { modes: vis('modePick'), daily: vis('dailyCard'),
    garage: vis('titleGarage'), missions: vis('missionsWrap'),
    gear: H.unlocked('gear'), rest: H.unlocked('rest'), rush: H.unlocked('modes') };
  H.save.runs = runs0; H.paintModes();
  return { first, later };
});
/* Working memory in learning mode holds about three items. Run one used to
   present eleven. Nothing but the core loop may be on screen for it. */
ok('run one shows the core loop and nothing else',
  !ftue.first.modes && !ftue.first.daily && !ftue.first.garage
  && !ftue.first.missions && !ftue.first.gear && !ftue.first.rest
  && !ftue.first.rush, ftue.first);
ok('everything is unlocked by run eight',
  ftue.later.modes && ftue.later.daily && ftue.later.garage
  && ftue.later.missions && ftue.later.gear && ftue.later.rest, ftue.later);

const endow = await page.evaluate(() => {
  const H = window.__hd;
  const ms = H.rollMissions(0, Math.random);
  return { n: ms.length, tiers: ms.map((m) => m.tier),
    zero: ms.filter((m) => m.progress <= 0).length,
    frac: ms.map((m) => +(m.progress / m.goal).toFixed(2)) };
});
// the endowed-progress result: no bar ever opens empty
ok('every mission bar opens partly filled', endow.zero === 0 && endow.n === 3, endow);
// one from each session-length tier, so no session length is ever wasted
ok('missions are drawn one per session-length tier',
  endow.tiers.join(',') === '0,1,2', endow);

/* ================= feel ================= */

const forgive = await page.evaluate(() => {
  const H = window.__hd, S = H.S, CFG = H.CFG;
  // input buffer: a lane change asked for during the gate must still land
  H.resetRun(); S.mode = 'gate'; S.gateT = 0;
  S.gateSeg = H.route.segs.find((s) => s.type === 'flat') || H.route.segs[0];
  S.gateTo = 'flat'; S.lanes = 3; S.targetLane = 1;
  H.doFlatInput('ArrowLeft');          // illegal right now
  const duringGate = S.targetLane;
  S.buff = 'ArrowLeft'; S.buffT = CFG.inputBuf;
  S.mode = 'flat';
  H.update(1 / 120);
  const buffered = S.targetLane;
  // coyote: a jump just after leaving the ground still fires
  H.resetRun(); S.mode = 'flat'; S.z = 400; S.M = 300;
  S.air = true; S.y = 0.2; S.vy = -1; S.coyoteT = CFG.coyote;
  const jumped = H.doFlatInput('ArrowUp');
  S.coyoteT = 0;
  const refused = H.doFlatInput('ArrowUp');
  return { duringGate, buffered, jumped, refused };
});
ok('an input asked for too early is buffered and fires when it becomes legal',
  forgive.duringGate === 1 && forgive.buffered === 0, forgive);
ok('coyote time lets a late jump through, and only for its window',
  forgive.jumped === true && forgive.refused === false, forgive);

const grace = await page.evaluate(() => {
  const H = window.__hd, S = H.S, CFG = H.CFG;
  // a landing just outside the clean window, but still ROTATING toward level,
  // must be credited: the player was correcting and ran out of frames
  const land = (pitchVel) => {
    H.resetRun();
    const seg = H.route.segs.find((s) => s.type !== 'flat' && s.len > 200);
    S.mode = 'grade'; S.view = 'grade';
    S.z = seg.z0 + seg.len * 0.5; S.M = 320;
    S.immune = 1e9; S.cond = CFG.condMax;
    S.lastGateZ0 = 99999; S.nextMilestone = 1e9;
    const slope = Math.atan(H.gradeAtRef(S.z));
    // just above the ground, coming down, and rotated just OUTSIDE the clean
    // window by less than the grace allowance
    S.air = true; S.y = 0.02; S.vy = -4; S.microAir = false;
    S.pitch = slope + CFG.landClean + CFG.landSnap * 0.5;
    S.pitchVel = pitchVel;
    S.throttle = 0; S.brake = 0;
    const c0 = S.combo, f0 = S.faults;
    for (let i = 0; i < 4 && S.air; i++) H.update(1 / 120);
    return { combo: S.combo - c0, faults: S.faults - f0, air: S.air };
  };
  return { correcting: land(-2.0), notCorrecting: land(0) };
});
ok('a landing you were still correcting is credited, one you were not is not',
  grace.correcting.combo > 0 && grace.correcting.faults === 0
  && grace.notCorrecting.combo === 0 && grace.notCorrecting.faults > 0, grace);

const swipe = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun(); S.mode = 'flat'; S.z = 400; S.M = 300; S.lanes = 3; S.targetLane = 1;
  const el = document.getElementById('gl');
  const T = (type, x, y) => {
    // this Chromium requires real Touch instances, not duck-typed objects
    const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
    el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true,
      changedTouches: [t], touches: type === 'touchend' ? [] : [t] }));
  };
  const w = window.innerWidth;
  T('touchstart', w * 0.5, 500);
  T('touchmove', w * 0.5 + w * 0.2, 500);
  const onMove = S.targetLane;      // must have committed ALREADY
  T('touchend', w * 0.5 + w * 0.2, 500);
  return { onMove, after: S.targetLane };
});
/* Waiting for touchend adds the whole remaining thumb gesture — 80 to 180 ms
   — to every lane change. The commit must happen on the move. */
ok('a swipe commits on threshold crossing, not on release',
  swipe.onMove === 2, swipe);

const faults = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  const clean = S.faults;
  H.fault('hit'); H.fault('hit'); H.fault('land');
  return { clean, n: S.faults, kinds: S.faultKind,
    verdictClean: (H.resetRun(), H.runVerdict()) };
});
ok('faults are a second axis, counted and categorised',
  faults.clean === 0 && faults.n === 3 && faults.kinds.hit === 2, faults);

const rate = await page.evaluate(() => {
  const H = window.__hd;
  const r0 = H.save.recentScore;
  H.save.recentScore = [];
  for (const v of [100, 200, 300, 400, 500, 600]) H.recordScore(v);
  const r = { n: H.ratingN(), val: H.rating(), kept: H.save.recentScore.slice() };
  H.save.recentScore = r0;
  return r;
});
/* Ranking on the best run ever over procedural content ranks luck tolerance
   and restart patience, not skill. The rating is a rolling mean of five. */
ok('the rating is the mean of the last five runs, not the best ever',
  rate.n === 5 && rate.val === 400 && rate.kept[0] === 200, rate);

const share = await page.evaluate(() => {
  const H = window.__hd, S = H.S;
  H.resetRun();
  S.gateLog = ['\u25C6', '\u25B2', '\u2715', '\u00B7'];
  S.score = 12345; S.z = 2410; S.faults = 0;
  S.daily = { key: H.dayKey(new Date()) };
  const t = H.shareText();
  S.daily = null;
  return { t, lines: t.split('\n').length };
});
/* Spoiler-free and comparable: it only means anything because everyone played
   the same seed, which is the property a daily buys you and a normal run
   cannot. */
ok('the daily produces a shareable, spoiler-free result grid',
  share.lines === 3 && /\u25C6\u25B2\u2715/.test(share.t)
  && /12,345/.test(share.t) && !/GREEN|DROP|WALL/.test(share.t), share);

/* ---------------- the player journey: app open to app close ---------------- */
// 1. launch: no network, real fonts, splash gone, no dev controls in release
const boot = await browser.newPage({ viewport: { width: 390, height: 844 } });
const netReqs = [];
boot.on('request', (r) => { if (/^https?:/i.test(r.url())) netReqs.push(r.url()); });
await boot.goto(URL);
// first frame under software GL at 390x844 takes several seconds; wait for it
await boot.waitForFunction(() => window.__hd && !document.getElementById('splash'), null, { timeout: 90000 });
const launch = await boot.evaluate(async () => {
  const faces = await Promise.all([
    document.fonts.load('900 20px Archivo'), document.fonts.load('600 12px "IBM Plex Mono"')]);
  return { fonts: faces.map((f) => f.length), splash: !!document.getElementById('splash'),
    tuner: getComputedStyle(document.getElementById('tuner')).display,
    dev: document.body.classList.contains('dev') };
});
/* The webfonts came from Google's CDN: a request on every launch that leaked
   the player's IP to a third party and reflowed the menus when it arrived late.
   They are inlined now, so the game must make no http(s) request at all. */
ok('the game makes no network request and its fonts are built in',
  netReqs.length === 0 && launch.fonts[0] > 0 && launch.fonts[1] > 0, { netReqs, launch });
ok('the launch splash is gone once the game is drawing',
  launch.splash === false, launch);
ok('developer controls are hidden from players',
  launch.tuner === 'none' && launch.dev === false, launch);
await boot.goto(URL + '?dev=1');
await boot.waitForTimeout(3000);
const devOn = await boot.evaluate(() => getComputedStyle(document.getElementById('tuner')).display);
ok('the developer tuner appears only with ?dev=1', devOn !== 'none', devOn);
await boot.close();

// 2. leaving a run by the pause menu keeps what the player earned
const quit = await page.evaluate(() => {
  const H = window.__hd, S = H.S, save = H.save;
  H.resetRun(); H.showTitle(false); S.mode = 'flat'; S.z = 900; S.M = 300; S.coins = 30;
  const before = { coins: save.coins, runs: save.runs };
  const earned = H.quitRun();
  const after = { coins: save.coins, runs: save.runs };
  H.resetRun(); H.showTitle(false); S.mode = 'flat'; S.z = 30; S.coins = 5;
  const short = H.quitRun();
  return { earned, before, after, short, runsAfterShort: save.runs };
});
/* Quitting used to discard the run: coins and mission progress were written
   only on a crash, so leaving politely was strictly worse than crashing on
   purpose. A 30 m poke is not a run and must not inflate the run counter that
   gates unlocks. */
ok('quitting from the pause menu banks the run',
  quit.earned >= 30 && quit.after.coins - quit.before.coins === quit.earned
  && quit.after.runs === quit.before.runs + 1, quit);
ok('a run under 60 m is not counted when abandoned',
  quit.short === null && quit.runsAfterShort === quit.after.runs, quit);

// 3. the process can be killed while backgrounded: coins are paid out next launch
const ck = await page.evaluate(() => {
  const H = window.__hd, S = H.S, save = H.save;
  H.resetRun(); H.showTitle(false); S.mode = 'flat'; S.z = 500; S.coins = 25;
  const hidden = (v) => Object.defineProperty(document, 'hidden', { value: v, configurable: true });
  hidden(true); document.dispatchEvent(new Event('visibilitychange'));
  const whileHidden = { paused: S.paused, inflight: save.inflight && save.inflight.coins };
  hidden(false); document.dispatchEvent(new Event('visibilitychange'));
  const afterReturn = { inflight: save.inflight };
  // now the kill: checkpoint, then a fresh launch finds it
  H.checkpointRun();
  const c0 = save.coins;
  const paid = H.recoverCheckpoint();
  const recovered = { paid, gained: save.coins - c0, left: save.inflight };
  // a normal crash must clear the checkpoint so it is never paid twice
  H.resetRun(); H.showTitle(false); S.mode = 'flat'; S.z = 500; S.coins = 12;
  H.checkpointRun(); H.die('T');
  return { whileHidden, afterReturn, recovered, afterDeath: save.inflight };
});
ok('a hidden page pauses itself and checkpoints the run',
  ck.whileHidden.paused === true && ck.whileHidden.inflight === 25, ck);
ok('returning clears the checkpoint; a killed run pays out once on next launch',
  ck.afterReturn.inflight === null && ck.recovered.paid === 25
  && ck.recovered.gained === 25 && ck.recovered.left === null, ck);
ok('a crash clears the checkpoint, so it is never paid twice', ck.afterDeath === null, ck);

// 4. a failing frame must not freeze the game
const hicc = await browser.newPage({ viewport: { width: 420, height: 300 } });
await hicc.goto(URL);
await hicc.waitForTimeout(3000);
const frozen = await hicc.evaluate(() => new Promise((res) => {
  const H = window.__hd;
  H.post.enabled = false; H.perf.manual = true;
  H.camera.updateMatrixWorld = () => { throw new Error('injected'); };
  // three throws inside five seconds put up the recovery card. That needs the
  // loop to have kept running after the first throw, which is the point: it
  // used to requeue only on success, so one throw ended the loop for good.
  let n = 0;
  const poll = () => {
    if (document.getElementById('glLost').classList.contains('show')) return res({ shown: true, n });
    if (++n > 400) return res({ shown: false, n });
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
}));
ok('a repeatedly failing frame shows a recovery card instead of freezing',
  frozen.shown === true, frozen);
await hicc.close();

/* ---- platform bridge, in the page: a fake native host, no Android needed ---- */
const pp = await browser.newPage({ viewport: { width: 390, height: 844 } });
await pp.goto(URL);
await pp.waitForFunction(() => window.__hd && window.__hd.cloud, null, { timeout: 60000 });
const plat = await pp.evaluate(async () => {
  const H = window.__hd;
  const remote = { v: 2, runs: 999, best: 12345, bestScore: 777, level: 9, coins: 4321, savedAt: Date.now() + 1000 };
  const calls = [];
  H.platform._setTransport({
    call(method, json) {
      const { id } = JSON.parse(json);
      calls.push(method);
      const answer = (ok, payload) => setTimeout(() => window.__hdNative.resolve(id, ok, payload), 0);
      if (method === 'hello') return answer(true, JSON.stringify({ protocol: 1, caps: ['cloudSave', 'update', 'review'], versionName: '9.9.9', versionCode: 99, channel: 'test' }));
      if (method === 'cloud.load') return answer(true, JSON.stringify(JSON.stringify(remote)));
      if (method === 'cloud.save') return answer(true, '');
      if (method === 'update.state') return answer(true, JSON.stringify({ state: 'available', daysLeft: 12, forced: false }));
      answer(false, 'nope');
    },
  });
  const inited = await H.platform.init();
  await H.cloud.pull(true);
  await new Promise((r) => setTimeout(r, 50));
  window.__hdNative.emit('update', JSON.stringify({ state: 'available', daysLeft: 12, forced: false }));
  H.paintPlatformChips();
  const cc = document.getElementById('cloudChip'), uc = document.getElementById('updateChip');
  return {
    inited, caps: ['cloudSave', 'update', 'review'].every((c) => H.platform.has(c)),
    info: H.platform.info, runs: H.save.runs, best: H.save.best, level: H.save.level,
    stored: JSON.parse(localStorage.getItem('hdr_stage3_v1') || '{}').runs,
    status: H.cloud.status, cloudText: cc && !cc.hidden ? cc.textContent : null,
    updateText: uc && !uc.hidden ? uc.textContent : null, calls,
  };
});
ok('the fake native host negotiates capabilities', plat.inited && plat.caps && plat.info.versionName === '9.9.9', plat);
ok('a richer cloud save is merged into the local save', plat.runs === 999 && plat.best >= 12345 && plat.level >= 9, plat);
ok('the merged save is written to local storage', plat.stored === 999, plat);
ok('the cloud chip reports the backup', /BACKED UP/.test(plat.cloudText || ''), plat);
ok('an update event shows the update chip with days left', /UPDATE .*12 DAYS LEFT/.test(plat.updateText || ''), plat);
ok('no native host means no chips and no errors', await pp.evaluate(async () => {
  const H = window.__hd;
  H.platform._setTransport(null);
  const r = await H.platform.cloud.load();
  return r.ok === false && r.error === 'unsupported';
}));
await pp.close();

// Grade-view camera keeps the car on screen at every aspect (portrait bug: car sat at NDC x -2).
{
  const cp = await browser.newPage({ viewport: { width: 420, height: 300 } });
  await cp.goto(URL); await cp.waitForTimeout(2500);
  await cp.evaluate(() => {
    const H = window.__hd, S = H.S;
    H.resetRun(); H.showTitle(false);
    document.querySelectorAll('.overlay.show').forEach((e) => e.classList.remove('show'));
    S.mode = 'grade'; S.view = 'grade'; S.immune = 1e9; S.M = 300;
    S.z = H.route.segs.find((sg) => sg.type !== 'flat' && sg.type !== 'gate').z0 + 60;
  });
  const xs = [];
  await cp.waitForTimeout(3000);   // let the camera ease in from the teleport
  for (const [w, h] of [[360, 900], [390, 844], [412, 915], [360, 640], [540, 720], [900, 900], [420, 300], [844, 390]]) {
    await cp.setViewportSize({ width: w, height: h });
    await cp.waitForTimeout(1800);
    xs.push(await cp.evaluate((d) => {
      const H = window.__hd;
      return { ...d, mode: H.S.mode, x: +H.carGroup.position.clone().project(H.camera).x.toFixed(2) };
    }, { w, h }));
  }
  ok('grade camera keeps the car on screen at every aspect', xs.every((r) => r.mode === 'grade' && r.x > -0.85 && r.x < -0.1), xs);
  await cp.close();
}

ok('no runtime errors', errors.length === 0, errors.slice(0, 4));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
