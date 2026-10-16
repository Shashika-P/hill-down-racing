/* The one door between the game and the phone.

   WHY ONE DOOR. Everything that lives outside the WebView (cloud save, Play
   sign-in, in-app updates, review prompts, whatever comes next) used to mean a
   new @JavascriptInterface method, a new JS call site, and a new way for the
   game to hang when a service is missing. Now there is a single native entry
   point, `HDNative.call(method, json)`, and a single return path. A new
   service is a Kotlin handler plus a JS wrapper here; game code only ever sees
   the wrapper.

   THE RULES THAT KEEP IT SAFE
     - Calls never reject and never throw. They resolve { ok, data, error }.
       A missing service, a dead one and a slow one are all just `ok: false`,
       so no platform problem can crash or stall the game.
     - Every call has a timeout (8 s), because a native callback that never
       comes back would otherwise leave a promise pending forever.
     - Off the phone (a desktop browser, the test suite) there is no
       HDNative, and everything resolves { ok: false, error: 'unsupported' }.
       The game must already work in that case; it is the default state.
     - Capabilities are negotiated, not assumed: `hello` returns what this
       APK can do, and the game asks `has('cloudSave')`. That is what lets a
       newer game run inside an older APK and vice versa.

   PROTOCOL (version 1)
     JS -> native   HDNative.call(method: string, json: '{"id":n,"args":{}}')
     native -> JS   window.__hdNative.resolve(id, ok, jsonOrErrorString)
                    window.__hdNative.emit(eventName, json)                  */

export const PROTOCOL = 1;
const DEFAULT_TIMEOUT_MS = 8000;

export function createPlatform(win = (typeof window !== 'undefined' ? window : {})) {
  let override = null;              // tests inject a fake transport here
  let caps = new Set();
  let info = null;
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();

  const transport = () => override || win.HDNative || null;

  function call(method, args, timeoutMs) {
    const t = transport();
    if (!t) return Promise.resolve({ ok: false, error: 'unsupported' });
    return new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: 'timeout' });
      }, timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : timeoutMs);
      pending.set(id, (ok, payload) => {
        clearTimeout(timer);
        if (!ok) return resolve({ ok: false, error: String(payload) });
        let data = payload;
        if (typeof payload === 'string' && payload !== '') {
          try { data = JSON.parse(payload); } catch (e) { data = payload; }
        } else if (payload === '') data = null;
        resolve({ ok: true, data });
      });
      try { t.call(method, JSON.stringify({ id, args: args || {} })); }
      catch (e) {
        clearTimeout(timer); pending.delete(id);
        resolve({ ok: false, error: String((e && e.message) || e) });
      }
    });
  }

  // the native side calls these; they are installed on window, never imported
  const inbound = {
    resolve(id, ok, payload) {
      const fn = pending.get(id);
      if (!fn) return;                       // late answer to a call that timed out
      pending.delete(id);
      fn(!!ok, payload);
    },
    emit(name, payload) {
      let data = payload;
      if (typeof payload === 'string' && payload !== '') { try { data = JSON.parse(payload); } catch (e) { /* keep string */ } }
      for (const fn of listeners.get(name) || []) {
        try { fn(data); } catch (e) { /* one bad listener must not stop the rest */ }
      }
    },
  };
  win.__hdNative = inbound;

  return {
    protocol: PROTOCOL,
    call,
    inbound,

    /* Handshake. Safe to call when there is no native host: it resolves false. */
    async init() {
      const r = await call('hello', { protocol: PROTOCOL }, 3000);
      if (!r.ok || !r.data || typeof r.data !== 'object') { caps = new Set(); info = null; return false; }
      caps = new Set(Array.isArray(r.data.caps) ? r.data.caps : []);
      info = { versionName: String(r.data.versionName || ''), versionCode: Number(r.data.versionCode) || 0,
        channel: String(r.data.channel || ''), protocol: Number(r.data.protocol) || 0 };
      return true;
    },
    has: (cap) => caps.has(cap),
    get info() { return info; },
    get available() { return !!transport(); },

    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name).delete(fn);
    },

    // ---- services. Each is a thin, typed wrapper; add new ones here. ----
    cloud: {
      load: () => call('cloud.load'),                          // data: string | null
      save: (json) => call('cloud.save', { json }, 15000),
    },
    signIn: () => call('auth.signIn', {}, 30000),
    update: {
      state: () => call('update.state'),                       // { state, daysLeft, forced }
      start: () => call('update.start', {}, 60000),
    },
    review: { request: () => call('review.request') },
    log: (level, message) => call('log', { level, message: String(message).slice(0, 500) }, 1000),

    _setTransport(t) { override = t; },                        // tests only
  };
}

export const platform = createPlatform();
