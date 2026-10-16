// Hazard measurements (rockfall response, engine-seize causes). Not part of the shipped suite.
// Usage: CHROME_PATH=<chromium> node tools/measure-hazards.mjs rock|lead|seize   (needs a built dist/index.html)
// Writes rock.json / lead.json / seize.json in the current directory.
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import fs from 'node:fs';

const URL = pathToFileURL(join(process.cwd(), 'dist', 'index.html')).href;
const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 420, height: 300 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(URL);
await page.waitForTimeout(3000);

const MODE = process.argv[2] || 'rock';
if (process.env.NOKISS) await page.evaluate(() => { window.__NOKISS = 1; });
if (process.env.BASE) await page.evaluate(() => { window.__BASE = 1; });
const LEADS = MODE === 'lead' ? [1.6, 2.0, 2.5, 3.0] : [null];

if (MODE === 'rock' || MODE === 'lead') {
  const all = [];
  for (const lead of LEADS) for (const id of ['green', 'drop', 'wall']) {
    await page.evaluate((r) => window.__hd.switchRoute(r), id);
    await page.waitForTimeout(800);
    const res = await page.evaluate((lead) => {
      const H = window.__hd, S = H.S, out = [];
      if (lead) H.CFG.fallLead = lead; else H.CFG.fallLead = 2.0;
      if (window.__NOKISS) H.CFG.crestMul = 1;
      if (window.__BASE) H.CFG.brakeBite = 0;
      const key = (k, d) => window.dispatchEvent(new KeyboardEvent(d ? 'keydown' : 'keyup', { key: k }));
      const policies = lead ? ['hold', 'ease', 'brake'] : ['hold', 'ease', 'brake', 'push', 'boost'];
      const delays = [0, 0.3, 0.6, 1.0, 1.4];
      const fallers = H.gradeContent.fallers.map((f, i) => i);
      for (const fi of fallers) {
        for (const M0 of [200, 320, 450]) for (const startThr of (lead ? [1] : [1, 0])) for (const pol of policies) {
          for (const delay of (pol === 'hold' ? [0] : delays)) {
            H.resetRun(); H.showTitle(false);
            const f = H.gradeContent.fallers[fi];
            S.mode = 'grade'; S.view = 'grade'; S.lanes = 1; S.targetLane = 0; S.x = 0;
            const z0 = Math.max(f.z - 230, H.segAt(H.route, f.z).z0 + 3);
            S.z = z0; S.M = M0; S.air = false; S.y = 0; S.vy = 0; S.immune = 1e9;
            S.boostReady = true; S.boostMeter = 100;
            if (startThr) key('ArrowRight', true);
            let armed = false, t = 0, applied = false, n = 0, dur = 0, armDz = 0, armM = 0;
            while (n++ < 3000 && S.mode !== 'dead' && f.state !== 'done') {
              if (!armed && f.state === 'warn') { armed = true; S.immune = 0; dur = f.dur; armDz = f.z - S.z; armM = S.M; }
              if (!armed) S.immune = 1e9;
              if (armed && !applied && t >= delay - 1e-9) {
                applied = true;
                if (pol === 'ease') key('ArrowRight', false);
                else if (pol === 'brake') { key('ArrowRight', false); key('ArrowLeft', true); }
                else if (pol === 'push') key('ArrowRight', true);
                else if (pol === 'boost') { key('ArrowRight', true); H.fireBoost(); }
              }
              H.update(1 / 120);
              if (armed) t += 1 / 120;
            }
            key('ArrowRight', false); key('ArrowLeft', false);
            const crushed = S.mode === 'dead' && /ROCKFALL/.test(S.deadReason || '');
            const other = S.mode === 'dead' && !crushed;
            out.push({ fi, startDz: Math.round(f.z - z0), z: Math.round(f.z), M0, startThr, pol, delay, armed, dur: +dur.toFixed(2), armDz: Math.round(armDz), armM: Math.round(armM), crushed, other, why: other ? S.deadReason : '' });
          }
        }
      }
      H.CFG.fallLead = 2.0;
      return out;
    }, lead);
    for (const r of res) all.push({ route: id, lead, ...r });
    console.log(id, 'runs', res.length);
  }
  fs.writeFileSync(process.env.BASE ? 'rock_base.json' : process.env.NOKISS ? 'rock_nokiss.json' : MODE === 'lead' ? 'lead.json' : 'rock.json', JSON.stringify(all));
}

if (MODE === 'seize') {
  const all = [];
  for (const id of ['green', 'drop', 'wall']) {
    await page.evaluate((r) => window.__hd.switchRoute(r), id);
    await page.waitForTimeout(800);
    const res = await page.evaluate(() => {
      const H = window.__hd, S = H.S;
      const key = (k, d) => window.dispatchEvent(new KeyboardEvent(d ? 'keydown' : 'keyup', { key: k }));
      H.resetRun(); H.showTitle(false);
      const events = [];
      let lastCond = S.cond, n = 0, lastMode = S.mode, seizeSeen = false;
      key('ArrowRight', true);
      while (n++ < 400000 && S.mode !== 'dead' && S.z < 3000) {
        if (S.mode === 'flat') S.immune = 1e9; else if (S.immune > 1e8) S.immune = 0;
        H.update(1 / 120);
        if (S.cond < lastCond - 0.01) { events.push({ e: 'dmg', z: Math.round(S.z), d: +(lastCond - S.cond).toFixed(1), cond: +S.cond.toFixed(1), air: S.air, M: Math.round(S.M), mode: S.mode }); }
        lastCond = S.cond;
        if (S.seizeT > 0 && !seizeSeen) { seizeSeen = true; events.push({ e: 'seize', z: Math.round(S.z), reason: S.seizeReason, cond: +S.cond.toFixed(1), stallT: +S.stallT.toFixed(2) }); }
        if (S.stallT > 0.5 && !S.seizeT) events.push({ e: 'stall', z: Math.round(S.z), stallT: +S.stallT.toFixed(2), M: Math.round(S.M) });
      }
      key('ArrowRight', false);
      return { dead: S.mode === 'dead', reason: S.deadReason, z: Math.round(S.z), events: events.slice(-40), nEvents: events.length };
    });
    all.push({ route: id, ...res });
  }
  fs.writeFileSync('seize.json', JSON.stringify(all, null, 1));
  console.log(JSON.stringify(all.map((a) => ({ route: a.route, dead: a.dead, reason: a.reason, z: a.z, nEvents: a.nEvents })), null, 1));
}
await browser.close();
