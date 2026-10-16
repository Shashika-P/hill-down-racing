/* Cloud save orchestration. Everything it touches is injected (platform, the
   save accessors, the clock, the timers), so the whole state machine is tested
   in Node with fakes and no browser.

   STATES  off | signedOut | syncing | synced | error | needsUpdate

   THE RULES
     - Pull first, merge, then push only if the merge changed something the
       cloud does not already hold. A push-first design overwrites the very
       progress the merge exists to protect.
     - Never push over a remote we could not read. An unparseable remote
       becomes 'error' and is left alone; a save from a NEWER game becomes
       'needsUpdate' and is left alone (this build does not understand it, and
       with forced updates it is about to be replaced anyway).
     - Pushes are debounced. commitRun() and every settings change write the
       local save, and the cloud does not need each of them.
     - Operations are serialised, so a run that ends mid-sync queues one more
       push instead of racing the pull.                                      */

import { migrate, isTooNew, mergeSaves, sameSave } from './savesync.js';

export function createCloudSync({
  platform, getSave, applySave,
  onStatus = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout,
  now = Date.now, debounceMs = 5000, minPullGapMs = 60000,
}) {
  let status = 'off';
  let timer = null;
  let chain = Promise.resolve();
  let lastPull = -Infinity;
  let lastOkAt = 0;

  const set = (s) => { if (s !== status) { status = s; onStatus(s); } return s; };
  const enqueue = (fn) => (chain = chain.then(fn, fn));

  async function push() {
    const r = await platform.cloud.save(JSON.stringify(getSave()));
    if (r.ok) { lastOkAt = now(); return set('synced'); }
    return set(r.error === 'signed-out' ? 'signedOut' : 'error');
  }

  async function doPull() {
    if (!platform.has('cloudSave')) return set('off');
    set('syncing');
    lastPull = now();
    const r = await platform.cloud.load();
    if (!r.ok) return set(r.error === 'signed-out' ? 'signedOut' : 'error');

    // nothing stored yet: this device's progress becomes the backup
    if (r.data === null || r.data === undefined || r.data === '') return push();

    let remote;
    try { remote = migrate(typeof r.data === 'string' ? JSON.parse(r.data) : r.data); }
    catch (e) { return set('error'); }
    if (!remote) return set('error');
    if (isTooNew(remote)) return set('needsUpdate');

    const local = getSave();
    const merged = mergeSaves(local, remote);
    if (!sameSave(merged, local)) applySave(merged);
    // upload only if the cloud is behind the merge
    if (!sameSave(merged, remote)) return push();
    lastOkAt = now();
    return set('synced');
  }

  return {
    get status() { return status; },
    get lastOkAt() { return lastOkAt; },

    // boot, after sign-in, and on return to the title. Rate-limited unless forced.
    pull(force) {
      if (!force && now() - lastPull < minPullGapMs) return chain;
      return enqueue(doPull);
    },

    // called after anything worth backing up; coalesces bursts into one upload
    schedulePush() {
      if (status === 'off' || status === 'needsUpdate') return;
      if (timer !== null) clearTimer(timer);
      timer = setTimer(() => { timer = null; enqueue(push); }, debounceMs);
    },

    // the app is going to the background and may not come back: upload now
    flush() {
      if (status === 'off' || status === 'needsUpdate') return chain;
      if (timer !== null) { clearTimer(timer); timer = null; }
      return enqueue(push);
    },

    async signIn() {
      const r = await platform.signIn();
      if (!r.ok) return set('signedOut');
      return this.pull(true);
    },
  };
}
