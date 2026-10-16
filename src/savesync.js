/* Save schema, migration and merge. Pure functions, no DOM, no game imports:
   this file is unit-tested directly in Node, and it must stay that way.

   WHY A MERGE AT ALL. A player who installs on a second phone, or reinstalls,
   has two saves. "Newest wins" silently deletes whichever device played less
   recently, which is exactly the progress people are most upset to lose. A
   blind sum double-counts coins. So each field gets the rule its meaning
   demands, and the rules live here in one table rather than scattered.

   WHY A SCHEMA VERSION. The save had no version, so the first time a field
   changed shape there would have been no way to tell an old save from a
   corrupt one. `v` is written from now on, and a save from a NEWER game than
   this one is never merged (see isTooNew): with a forced update policy an old
   build will meet new saves, and it must refuse to guess rather than clobber
   fields it does not understand. */

export const SAVE_SCHEMA = 2;

// numbers that only ever go up, so the larger one is always the truth
const MAX_FIELDS = ['best', 'bestScore', 'bestCombo', 'bestKiss', 'level', 'mult', 'runs', 'boostLvl'];
// per-device preferences: the device you are holding decides
const LOCAL_FIELDS = ['sound', 'music', 'haptics', 'motion', 'rules', 'route', 'vehicle'];
const NEVER_SYNC = ['inflight'];

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const num = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

/* Bring any stored save up to the current schema, or reject it.
   Returns null for something that is not a save, { tooNew: true } for one
   written by a newer game, otherwise a plain object at SAVE_SCHEMA. Numbers
   are coerced so a corrupted field cannot poison a merge with NaN. */
export function migrate(raw) {
  if (!isObj(raw)) return null;
  const v = num(raw.v, 1);
  if (v > SAVE_SCHEMA) return { tooNew: true, v };
  const out = { ...raw };
  for (const k of MAX_FIELDS) if (k in out) out[k] = Math.max(0, num(out[k], 0));
  out.coins = Math.min(1e9, Math.max(0, num(out.coins, 0)));
  out.savedAt = Math.max(0, num(out.savedAt, 0));
  for (const k of NEVER_SYNC) delete out[k];
  out.v = SAVE_SCHEMA;
  return out;
}

export const isTooNew = (m) => !!(m && m.tooNew);

// the snapshot that leads a merge: more runs played wins, then the later save,
// then local (so a tie can never move data off the device in the player's hand)
function pickPrimary(local, remote) {
  const lr = num(local.runs, 0), rr = num(remote.runs, 0);
  if (lr !== rr) return lr > rr ? 'local' : 'remote';
  const ls = num(local.savedAt, 0), rs = num(remote.savedAt, 0);
  if (ls !== rs) return ls > rs ? 'local' : 'remote';
  return 'local';
}

const maxMap = (a, b, leaf) => {
  const out = {};
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const x = a && a[k], y = b && b[k];
    out[k] = isObj(x) || isObj(y) ? maxMap(x, y, leaf) : Math.max(num(x, 0), num(y, 0));
  }
  return out;
};

/* Merge two saves (both already through migrate()). The result is what both
   devices should converge on. Properties the tests pin down:
     - idempotent:  merge(a, a) equals a
     - monotone:    no best, level, run count, owned item or upgrade ever drops
     - no double-counting: coins and consumables come from ONE side */
export function mergeSaves(localIn, remoteIn) {
  const local = migrate(localIn), remote = migrate(remoteIn);
  if (!local) return remote;
  if (!remote || remote.tooNew) return local;
  const lead = pickPrimary(local, remote) === 'local' ? local : remote;
  const other = lead === local ? remote : local;

  // unknown keys survive: a field this build has never heard of is not ours to drop
  const out = { ...other, ...lead };

  for (const k of MAX_FIELDS) out[k] = Math.max(num(local[k], 0), num(remote[k], 0));

  // coins are spent as well as earned, so they are NOT monotone; summing two
  // devices would mint money. The leading save's balance stands.
  out.coins = num(lead.coins, 0);

  // things you own never un-own
  const owned = [];
  for (const id of [...(local.owned || []), ...(remote.owned || [])]) if (!owned.includes(id)) owned.push(id);
  out.owned = owned;
  out.up = maxMap(local.up, remote.up);
  out.bestBy = maxMap(local.bestBy, remote.bestBy);
  out.tut = maxMap(local.tut, remote.tut);

  // consumables come from the lead: max() would let two devices each spend a
  // mortar and both keep it
  out.gear = { ...(lead.gear || {}) };
  out.freeRevive = num(lead.freeRevive, 0);

  // the streak that is further along (later day, then longer)
  const ls = isObj(local.streak) ? local.streak : {}, rs = isObj(remote.streak) ? remote.streak : {};
  const lastL = String(ls.last || ''), lastR = String(rs.last || '');
  const pick = lastL !== lastR ? (lastL > lastR ? ls : rs) : (num(ls.n, 0) >= num(rs.n, 0) ? ls : rs);
  out.streak = { ...pick, best: Math.max(num(ls.best, 0), num(rs.best, 0)) };

  // today's daily: whichever is for the later day; if the same day, played wins
  const dl = isObj(local.daily) ? local.daily : null, dr = isObj(remote.daily) ? remote.daily : null;
  if (dl && dr) {
    if (dl.key !== dr.key) out.daily = dl.key > dr.key ? dl : dr;
    else out.daily = dl.played || !dr.played ? dl : dr;
  } else out.daily = dl || dr || null;

  // ghosts: per route, keep this device's (they cannot be compared without
  // knowing their trace format, and losing a ghost is cheap). They are also
  // ~4000 numbers a route, so the game leaves them out of the cloud payload
  // entirely; only materialise the key when there is something in it, or every
  // pull would see "merged differs from remote" and re-upload for nothing.
  const gh = { ...(remote.ghosts || {}), ...(local.ghosts || {}) };
  if (Object.keys(gh).length) out.ghosts = gh; else delete out.ghosts;

  // preferences stay with the device
  for (const k of LOCAL_FIELDS) if (k in local) out[k] = local[k];

  out.savedAt = Math.max(num(local.savedAt, 0), num(remote.savedAt, 0));
  out.v = SAVE_SCHEMA;
  for (const k of NEVER_SYNC) delete out[k];
  return out;
}

// equality for "did the merge change anything worth uploading"
export const sameSave = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(x) {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (!isObj(x)) return x;
  const o = {};
  for (const k of Object.keys(x).sort()) o[k] = sortKeys(x[k]);
  return o;
}
