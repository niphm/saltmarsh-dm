// Local-first persistence + optional Supabase sync and auth. Contract: docs/ARCHITECTURE.md ("store.js API").
//
//   await store.init()        load localStorage; if Supabase is configured, restore the session and sync
//   store.get(key)            in-memory value (never undefined: [] or {} by default)
//   store.set(key, value)     save locally now, emit 'store:change' {key, source:'local'}, queue a push (~800ms)
//   auth.configured / auth.user / auth.signInWithPassword / auth.signInWithOtp / auth.verifyOtp / auth.signOut
//
// Extras (used by js/account.js): store.flush(), store.sync(), store.clearLocal(), store.status,
// bus event 'store:sync' { state: 'local'|'signed-out'|'syncing'|'synced'|'pending'|'offline'|'error', error?, pending }.
//
// Remote schema (supabase/migrations/0001_init.sql): one generic table `dm_records`
//   (owner, collection, id, data jsonb, updated_at, deleted). Arrays of objects with an `id` map to one row per
//   object; anything else (notes, prefs) maps to a single row with id 'all'. Removing an object from an array
//   upserts its row with deleted = true so other devices drop it too.
import { bus } from './bus.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const SUPABASE_CDN = 'https://esm.sh/@supabase/supabase-js@2';
const TABLE = 'dm_records';
const ALL = 'all';
const PUSH_DELAY = 800;
const LS_DATA = 'dm.store.';          // dm.store.<key>        collection values
const LS_META = 'dm.sync.';           // dm.sync.pending / stamps / owner / dirty
const AUTH_STORAGE_KEY = 'dm.auth';   // supabase-js session storage key

const KINDS = { npcs: 'array', privateSpells: 'array', notes: 'object', presets: 'array', prefs: 'object' };
const COLLECTIONS = Object.keys(KINDS);

// ---------- localStorage helpers (never throw: private mode / quota) ----------
const lsGet = k => { try { const v = localStorage.getItem(k); return v == null ? undefined : JSON.parse(v); } catch { return undefined; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { console.warn('[store] localStorage write failed', k, e); return false; } };
const lsDel = k => { try { localStorage.removeItem(k); } catch { /* ignore */ } };
const lsKeys = () => { try { return Object.keys(localStorage); } catch { return []; } };

// ---------- state ----------
const mem = {};            // key -> value (what get() returns)
const snap = {};           // key -> Map(id -> json) for row arrays, or json string, as last saved/synced
let pending = {};          // key -> { id: 'upsert'|'delete' } not yet pushed
let stamps = {};           // key -> { id: ms } local modification time per record
let client = null;
let channel = null;
let pushTimer = null;
let pushing = null;
let pushAgain = false;
let syncing = null;
let lastSync = 0;
let listenersBound = false;
let status = { state: 'local', error: null, pending: 0 };

const emptyOf = key => (KINDS[key] === 'object' ? {} : []);
const isRowArray = v => Array.isArray(v) && v.every(x => x && typeof x === 'object' && x.id != null && x.id !== '');
const rowMode = (key, v) => (KINDS[key] === 'object' ? false : isRowArray(v ?? []));
const pendingCount = () => Object.values(pending).reduce((n, p) => n + Object.keys(p).length, 0);
const saveMeta = () => { lsSet(LS_META + 'pending', pending); lsSet(LS_META + 'stamps', stamps); };
const setDirty = on => { if (on) lsSet(LS_META + 'dirty', 1); else lsDel(LS_META + 'dirty'); };
const toMs = v => (v == null ? null : typeof v === 'number' ? v : (Number.isFinite(Date.parse(v)) ? Date.parse(v) : null));
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const setStatus = (state, error = null) => {
  status = { state, error: error ? String(error.message || error) : null, pending: pendingCount() };
  store.status = status;
  bus.emit('store:sync', status);
};

const takeSnap = key => {
  const v = mem[key];
  snap[key] = rowMode(key, v) ? new Map(v.map(x => [String(x.id), JSON.stringify(x)])) : JSON.stringify(v ?? emptyOf(key));
};

const mark = (key, id, op, at = Date.now()) => {
  (pending[key] ||= {})[id] = op;
  (stamps[key] ||= {})[id] = at;
};
const unmark = (key, id) => { if (pending[key]) { delete pending[key][id]; if (!Object.keys(pending[key]).length) delete pending[key]; } };

const writeLocal = (key, value) => { mem[key] = value; lsSet(LS_DATA + key, value); takeSnap(key); };

const loadLocal = () => {
  const keys = new Set(COLLECTIONS);
  lsKeys().filter(k => k.startsWith(LS_DATA)).forEach(k => keys.add(k.slice(LS_DATA.length)));
  for (const key of keys) {
    const v = lsGet(LS_DATA + key);
    mem[key] = v === undefined || v === null ? emptyOf(key) : v;
    takeSnap(key);
  }
  pending = lsGet(LS_META + 'pending') || {};
  stamps = lsGet(LS_META + 'stamps') || {};
};

// ---------- public: auth ----------
export const auth = {
  configured: Boolean(SUPABASE_URL && SUPABASE_ANON_KEY),
  user: null,
  offline: false, // true when signed in from a cached session but supabase-js could not be loaded

  async signInWithPassword(email, password) {
    const c = await ensureClient();
    if (!c) return { error: notReady() };
    const { data, error } = await c.auth.signInWithPassword({ email: String(email).trim(), password });
    if (!error) handleAuth(data?.session);
    return { error };
  },

  async signInWithOtp(email) {
    const c = await ensureClient();
    if (!c) return { error: notReady() };
    const { error } = await c.auth.signInWithOtp({
      email: String(email).trim(),
      options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: false }
    });
    return { error };
  },

  // 6-digit code from the magic-link email (works inside an iPhone home-screen app, where the link would open Safari).
  async verifyOtp(email, token) {
    const c = await ensureClient();
    if (!c) return { error: notReady() };
    const { data, error } = await c.auth.verifyOtp({ email: String(email).trim(), token: String(token).trim(), type: 'email' });
    if (!error) handleAuth(data?.session);
    return { error };
  },

  // Keeps the local cache unless { clearLocal: true }.
  async signOut({ clearLocal = false } = {}) {
    let error = null;
    if (client && auth.user && pendingCount()) await Promise.race([push(), wait(3000)]);
    stopRealtime();
    if (client) {
      ({ error } = await client.auth.signOut());
      if (error) ({ error } = await client.auth.signOut({ scope: 'local' }));
    }
    lsDel(AUTH_STORAGE_KEY);
    handleAuth(null);
    if (clearLocal) store.clearLocal();
    return { error: error || null };
  }
};

const notReady = () => new Error(navigator.onLine === false ? 'You are offline.' : 'Could not reach Supabase. Check your connection and try again.');
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---------- public: store ----------
export const store = {
  status,

  async init() {
    loadLocal();
    bindListeners();
    if (!auth.configured) { setStatus('local'); return; }
    setStatus('signed-out');
    const c = await ensureClient();
    if (!c) {
      // Offline at boot: trust the cached session so the DM can still use the local cache at the table.
      const cached = lsGet(AUTH_STORAGE_KEY);
      const u = cached?.user || cached?.currentSession?.user;
      if (u?.id) { auth.user = { id: u.id, email: u.email || '' }; auth.offline = true; setStatus('offline'); }
      return;
    }
    let session = null;
    try { ({ data: { session } } = await c.auth.getSession()); } catch (e) { console.warn('[store] getSession failed', e); }
    if (session?.user) {
      auth.user = { id: session.user.id, email: session.user.email || '' };
      adoptOwner(auth.user.id);
      // Don't hold up boot for long on a slow connection; the sync finishes in the background.
      await Promise.race([store.sync(), wait(4000)]);
      startRealtime();
    }
  },

  get(key) {
    if (!(key in mem)) mem[key] = emptyOf(key);
    return mem[key];
  },

  set(key, value) {
    if (value === undefined || value === null) value = emptyOf(key);
    const now = Date.now();
    const prev = snap[key];
    mem[key] = value;
    lsSet(LS_DATA + key, value);
    if (rowMode(key, value) && !(typeof prev === 'string' && prev !== '[]')) {
      const before = prev instanceof Map ? prev : new Map();
      const after = new Map(value.map(x => [String(x.id), JSON.stringify(x)]));
      for (const [id, json] of after) if (before.get(id) !== json) mark(key, id, 'upsert', now);
      for (const id of before.keys()) if (!after.has(id)) mark(key, id, 'delete', now);
      snap[key] = after;
    } else {
      const json = JSON.stringify(value);
      if (json !== prev) mark(key, ALL, 'upsert', now);
      snap[key] = json;
    }
    saveMeta();
    bus.emit('store:change', { key, source: 'local' });
    if (auth.configured && auth.user) { setDirty(true); schedulePush(); setStatus('pending'); }
  },

  // Push queued changes now (e.g. before leaving). Resolves when done or failed.
  flush() { clearTimeout(pushTimer); return push(); },

  // Pull everything from Supabase, merge with local, push local-only/newer records.
  sync() {
    if (!client || !auth.user) return Promise.resolve();
    if (syncing) return syncing;
    syncing = pullAndMerge().finally(() => { syncing = null; });
    return syncing;
  },

  // Remove the local cache on this device (does NOT delete anything in Supabase).
  clearLocal() {
    clearTimeout(pushTimer);
    lsKeys().filter(k => k.startsWith(LS_DATA) || k.startsWith(LS_META)).forEach(lsDel);
    pending = {}; stamps = {};
    for (const key of Object.keys(mem)) { mem[key] = emptyOf(key); takeSnap(key); }
    for (const key of Object.keys(mem)) bus.emit('store:change', { key, source: 'clear' });
    setStatus(auth.configured ? (auth.user ? 'synced' : 'signed-out') : 'local');
  }
};

// ---------- Supabase client ----------
let clientPromise = null;
function ensureClient() {
  if (!auth.configured) return Promise.resolve(null);
  if (client) return Promise.resolve(client);
  if (clientPromise) return clientPromise;
  clientPromise = import(SUPABASE_CDN).then(({ createClient }) => {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: AUTH_STORAGE_KEY }
    });
    // supabase-js warns against awaiting its own calls inside this callback, so defer the work.
    client.auth.onAuthStateChange((_event, session) => setTimeout(() => handleAuth(session), 0));
    auth.offline = false;
    return client;
  }).catch(e => {
    console.warn('[store] could not load supabase-js', e);
    clientPromise = null;
    return null;
  });
  return clientPromise;
}

function handleAuth(session) {
  const u = session?.user ? { id: session.user.id, email: session.user.email || '' } : null;
  if ((u?.id || null) === (auth.user?.id || null) && !auth.offline) return;
  const wasOffline = auth.offline;
  auth.offline = false;
  auth.user = u;
  if (u) {
    adoptOwner(u.id);
    store.sync().then(startRealtime);
  } else {
    stopRealtime();
    setStatus('signed-out');
  }
  if (!wasOffline || !u) bus.emit('auth:change', { user: u });
}

// If a different account signs in on this device, don't leak/merge the previous account's cache into it.
function adoptOwner(uid) {
  const owner = lsGet(LS_META + 'owner');
  if (owner && owner !== uid) store.clearLocal();
  lsSet(LS_META + 'owner', uid);
}

// ---------- push ----------
function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, PUSH_DELAY);
}

function buildRow(key, id, op) {
  const base = { owner: auth.user.id, collection: key, id };
  if (op === 'delete') return { ...base, data: null, deleted: true };
  if (id === ALL) return { ...base, data: mem[key] ?? emptyOf(key), deleted: false };
  const rec = Array.isArray(mem[key]) ? mem[key].find(x => String(x?.id) === id) : null;
  return rec ? { ...base, data: rec, deleted: false } : { ...base, data: null, deleted: true };
}

function push() {
  if (!auth.configured || !auth.user) return Promise.resolve();
  if (pushing) { pushAgain = true; return pushing; }
  pushing = (async () => {
    const c = await ensureClient();
    if (!c || auth.offline || !pendingCount()) { if (!pendingCount()) setDirty(false); if (!c) setStatus('offline'); return; }
    const batch = [];
    for (const [key, ops] of Object.entries(pending)) {
      for (const [id, op] of Object.entries(ops)) batch.push({ key, id, op, at: stamps[key]?.[id], row: buildRow(key, id, op) });
    }
    setStatus('syncing');
    try {
      for (let i = 0; i < batch.length; i += 500) {
        const { error } = await c.from(TABLE).upsert(batch.slice(i, i + 500).map(b => b.row), { onConflict: 'owner,collection,id' });
        if (error) throw error;
      }
      // Only clear entries that weren't changed again while the request was in flight.
      for (const b of batch) if (pending[b.key]?.[b.id] === b.op && stamps[b.key]?.[b.id] === b.at) unmark(b.key, b.id);
      saveMeta();
      if (!pendingCount()) setDirty(false);
      setStatus(pendingCount() ? 'pending' : 'synced');
    } catch (e) {
      console.warn('[store] push failed; will retry when online / on next change', e);
      setDirty(true);
      setStatus(navigator.onLine === false ? 'offline' : 'error', e);
    }
  })().finally(() => {
    pushing = null;
    if (pushAgain) { pushAgain = false; schedulePush(); }
  });
  return pushing;
}

// ---------- pull + merge ----------
async function fetchAll(c, uid) {
  const rows = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await c.from(TABLE).select('collection,id,data,updated_at,deleted')
      .eq('owner', uid).order('collection').order('id').range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

async function pullAndMerge() {
  const c = await ensureClient();
  if (!c || !auth.user) return;
  setStatus('syncing');
  try {
    const rows = await fetchAll(c, auth.user.id);
    const byKey = {};
    rows.forEach(r => (byKey[r.collection] ||= []).push(r));
    const keys = new Set([...COLLECTIONS, ...Object.keys(byKey)]);
    const changed = [];
    for (const key of keys) if (mergeRows(key, byKey[key] || [], true)) changed.push(key);
    saveMeta();
    lastSync = Date.now();
    changed.forEach(key => bus.emit('store:change', { key, source: 'remote' }));
  } catch (e) {
    console.warn('[store] pull failed', e);
    setStatus(navigator.onLine === false ? 'offline' : 'error', e);
    return;
  }
  if (pendingCount()) { setDirty(true); await push(); } else setStatus('synced');
}

// Merge remote rows for one collection into local. full = this is the complete remote set (initial sync),
// so local records missing remotely are queued for upload. Returns true if the local value changed.
function mergeRows(key, rows, full) {
  const local = mem[key] ?? emptyOf(key);
  const allRow = rows.find(r => r.id === ALL);
  const objectMode = KINDS[key] === 'object' || !!allRow || (!isRowArray(local) && !(Array.isArray(local) && !local.length));
  stamps[key] ||= {};

  if (objectMode) {
    if (!allRow) {
      if (full && !sameJson(local, emptyOf(key)) && !pending[key]?.[ALL]) mark(key, ALL, 'upsert', stamps[key][ALL] || Date.now());
      return false;
    }
    const rAt = toMs(allRow.updated_at) || 0;
    const lAt = stamps[key][ALL] || 0;
    if (pending[key]?.[ALL] || lAt > rAt) { pending[key] ||= {}; pending[key][ALL] = 'upsert'; return false; }
    const value = allRow.deleted || allRow.data == null ? emptyOf(key) : allRow.data;
    stamps[key][ALL] = rAt;
    if (sameJson(value, local)) return false;
    writeLocal(key, value);
    return true;
  }

  const list = Array.isArray(local) ? local.slice() : [];
  const index = new Map(list.map((x, i) => [String(x.id), i]));
  const seen = new Set();
  let dirty = false;
  const removed = new Set();
  for (const r of rows) {
    const id = String(r.id);
    seen.add(id);
    const i = index.get(id);
    const l = i == null ? null : list[i];
    const rAt = toMs(r.updated_at) || 0;
    const lAt = stamps[key][id] || 0;
    const isPending = !!pending[key]?.[id];
    // Prefer explicit record timestamps (e.g. NPC.updatedAt) when both sides have them and they differ.
    const lRec = toMs(l?.updatedAt), rRec = toMs(r.data?.updatedAt);
    const remoteWins = lRec != null && rRec != null && lRec !== rRec ? rRec > lRec : !isPending && rAt >= lAt;
    if (r.deleted) {
      if (l && remoteWins) { removed.add(id); unmark(key, id); stamps[key][id] = rAt; dirty = true; }
      else if (l && !isPending) mark(key, id, 'upsert', lAt || Date.now());
      continue;
    }
    if (!l) {
      if (pending[key]?.[id] === 'delete' && !(rRec != null && rRec > (lAt || 0))) continue; // deleted here, offline
      list.push(r.data); index.set(id, list.length - 1); unmark(key, id); stamps[key][id] = rAt; dirty = true;
      continue;
    }
    if (sameJson(l, r.data)) { if (isPending && pending[key][id] === 'upsert') unmark(key, id); stamps[key][id] = Math.max(lAt, rAt); continue; }
    if (remoteWins) { list[i] = r.data; unmark(key, id); stamps[key][id] = rAt; dirty = true; }
    else if (!isPending) mark(key, id, 'upsert', lAt || Date.now());
  }
  if (full) {
    for (const x of list) {
      const id = String(x.id);
      if (!seen.has(id) && !pending[key]?.[id]) mark(key, id, 'upsert', stamps[key][id] || Date.now());
    }
  }
  if (!dirty) return false;
  writeLocal(key, removed.size ? list.filter(x => !removed.has(String(x.id))) : list);
  return true;
}

// ---------- realtime (live updates from other devices) ----------
function startRealtime() {
  if (!client || !auth.user || channel) return;
  try {
    channel = client.channel(`dm_records:${auth.user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: TABLE, filter: `owner=eq.${auth.user.id}` }, payload => {
        const row = payload.eventType === 'DELETE' ? { ...payload.old, deleted: true, updated_at: new Date().toISOString() } : payload.new;
        if (!row?.collection || row.id == null) return;
        if (mergeRows(row.collection, [row], false)) { saveMeta(); bus.emit('store:change', { key: row.collection, source: 'remote' }); }
      })
      .subscribe();
  } catch (e) { console.warn('[store] realtime unavailable', e); channel = null; }
}

function stopRealtime() {
  if (channel && client) { try { client.removeChannel(channel); } catch { /* ignore */ } }
  channel = null;
}

// ---------- offline resilience ----------
function bindListeners() {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('online', async () => {
    if (!auth.configured) return;
    if (auth.offline || !client) {
      const c = await ensureClient();
      if (c) {
        const { data } = await c.auth.getSession();
        if (data?.session) handleAuth(data.session);
      }
      return;
    }
    if (auth.user) store.sync();
  });
  window.addEventListener('offline', () => { if (auth.user) setStatus('offline'); });
  document.addEventListener('visibilitychange', () => {
    if (!auth.user || !client) return;
    if (document.visibilityState === 'hidden') { if (pendingCount()) store.flush(); }
    else if (Date.now() - lastSync > 30000) store.sync();
  });
}
