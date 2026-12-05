// NPC spell tracker: model, colours/theme, roster bar, active-NPC panel, cast controls, effects, rests, undo, editor.
// Contract: docs/ARCHITECTURE.md (npc.js API). Persists only through store ('npcs', 'prefs').
import { bus, escapeHtml, toast, uid } from './bus.js';
import { store } from './store.js';
import { getSpell, allSpells, levelLabel, ordinal } from './data.js';

/* =====================================================================================
   Pure model logic (no DOM, no store). Exported for unit tests.
   ===================================================================================== */

export const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
export const DEFAULT_HUE = 212;
export const LOG_CAP = 100;
// Curated hues that read well as a whole-page theme on the dark UI. Ordered so the first few are far apart.
export const PALETTE = [
  { name: 'Crimson', hue: 352 }, { name: 'Emerald', hue: 148 }, { name: 'Amber', hue: 38 },
  { name: 'Violet', hue: 268 }, { name: 'Teal', hue: 174 }, { name: 'Magenta', hue: 314 },
  { name: 'Ember', hue: 18 }, { name: 'Gold', hue: 50 }, { name: 'Indigo', hue: 240 },
  { name: 'Lime', hue: 88 }, { name: 'Orchid', hue: 290 }, { name: 'Rose', hue: 334 }
];
export const ABILITIES = ['Intelligence', 'Wisdom', 'Charisma', 'Strength', 'Dexterity', 'Constitution'];
// Standard full-caster slot table (PHB 2024 = 2014), index = caster level.
export const FULL_CASTER = [[],
  [2], [3], [4, 2], [4, 3], [4, 3, 2], [4, 3, 3], [4, 3, 3, 1], [4, 3, 3, 2], [4, 3, 3, 3, 1], [4, 3, 3, 3, 2],
  [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1, 1], [4, 3, 3, 3, 3, 1, 1, 1, 1], [4, 3, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 2, 1, 1]];
// Warlock Pact Magic: [count, slot level] by warlock level.
export const PACT_TABLE = [[0, 0], [1, 1], [2, 1], [2, 2], [2, 2], [2, 3], [2, 3], [2, 4], [2, 4], [2, 5], [2, 5],
  [3, 5], [3, 5], [3, 5], [3, 5], [3, 5], [3, 5], [4, 5], [4, 5], [4, 5], [4, 5]];

const clone = v => JSON.parse(JSON.stringify(v));
const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const defaultId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export const hueDistance = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
// Least-used palette hue among existing NPCs (ties -> palette order).
export const pickHue = (npcs = []) => {
  const counts = PALETTE.map(p => npcs.filter(n => hueDistance(Number(n.color), p.hue) < 10).length);
  return PALETTE[counts.indexOf(Math.min(...counts))].hue;
};

export const blankSlots = () => Object.fromEntries(LEVELS.map(l => [String(l), { max: 0, used: 0 }]));

export const normalizeNpc = (n = {}) => {
  const slots = blankSlots();
  LEVELS.forEach(l => {
    const s = n.slots?.[String(l)];
    if (s) { const max = clamp(int(s.max), 0, 20); slots[l] = { max, used: clamp(int(s.used), 0, max) }; }
  });
  let pact = null;
  if (n.pact && int(n.pact.level) > 0) {
    const max = clamp(int(n.pact.max), 0, 9);
    pact = { level: clamp(int(n.pact.level), 1, 9), max, used: clamp(int(n.pact.used), 0, max) };
  }
  const color = Number.isFinite(Number(n.color)) && n.color !== null && n.color !== '' ? ((int(n.color) % 360) + 360) % 360 : DEFAULT_HUE;
  return {
    id: n.id || defaultId(),
    name: String(n.name ?? 'New NPC'),
    role: String(n.role ?? ''),
    color,
    ability: n.ability || 'Intelligence',
    saveDc: int(n.saveDc, 13),
    attackBonus: int(n.attackBonus, 5),
    spells: (Array.isArray(n.spells) ? n.spells : []).filter(s => s && s.id).map(s => {
      const usage = ['slot', 'at_will', 'per_day'].includes(s.usage) ? s.usage : 'slot';
      const perDay = clamp(int(s.perDay, 1), 1, 20);
      return { id: s.id, usage, perDay, used: clamp(int(s.used), 0, perDay) };
    }),
    slots, pact,
    effects: (Array.isArray(n.effects) ? n.effects : []).filter(Boolean).map(e => ({
      id: e.id || defaultId(), spellId: e.spellId ?? null, label: String(e.label ?? 'Effect'), conc: !!e.conc,
      roundsLeft: e.roundsLeft == null || e.roundsLeft === '' ? null : Math.max(0, int(e.roundsLeft)),
      durText: e.durText ?? '', note: e.note ?? '', startedAt: e.startedAt ?? Date.now()
    })),
    log: Array.isArray(n.log) ? n.log.slice(-LOG_CAP) : [],
    inRoster: n.inRoster !== false,
    notes: String(n.notes ?? ''),
    updatedAt: n.updatedAt ?? Date.now()
  };
};

export const createNpc = (existing = [], fields = {}, ctx = {}) => normalizeNpc({
  id: (ctx.id || defaultId)(), name: `NPC ${existing.length + 1}`, color: pickHue(existing), inRoster: true,
  ability: 'Intelligence', saveDc: 13, attackBonus: 5, updatedAt: ctx.now ?? Date.now(), ...fields
});

export const duplicateNpc = (src, existing = [], ctx = {}) => {
  const n = normalizeNpc(clone(src));
  n.id = (ctx.id || defaultId)(); n.name = `${src.name} (copy)`; n.color = pickHue(existing);
  LEVELS.forEach(l => { n.slots[l].used = 0; });
  if (n.pact) n.pact.used = 0;
  n.spells.forEach(s => { s.used = 0; });
  n.effects = []; n.log = []; n.updatedAt = ctx.now ?? Date.now();
  return n;
};

export const applyCasterLevel = (npc, lvl) => {
  const n = clone(npc); const row = FULL_CASTER[clamp(int(lvl), 0, 20)] || [];
  LEVELS.forEach((l, i) => { const max = row[i] || 0; n.slots[l] = { max, used: Math.min(n.slots[l]?.used || 0, max) }; });
  return n;
};
export const applyPactLevel = (npc, lvl) => {
  const n = clone(npc); const [max, level] = PACT_TABLE[clamp(int(lvl), 0, 20)];
  n.pact = max ? { level, max, used: Math.min(n.pact?.used || 0, max) } : null;
  return n;
};

export const slotLeft = (npc, level) => { const s = npc.slots[String(level)]; return s ? Math.max(0, s.max - s.used) : 0; };
export const pactLeft = npc => (npc.pact ? Math.max(0, npc.pact.max - npc.pact.used) : 0);
export const hasAnySlots = npc => LEVELS.some(l => npc.slots[l].max > 0) || !!(npc.pact && npc.pact.max > 0);

// Lowest regular slot >= spell level with uses left; else a pact slot if its level is high enough.
export const chooseSlot = (npc, spellLevel) => {
  const min = Math.max(1, spellLevel);
  for (const l of LEVELS) if (l >= min && slotLeft(npc, l) > 0) return { kind: 'slot', level: l };
  if (npc.pact && npc.pact.level >= min && pactLeft(npc) > 0) return { kind: 'pact', level: npc.pact.level };
  return null;
};
// Every castable option (for the upcast picker).
export const slotOptions = (npc, spellLevel) => {
  const min = Math.max(1, spellLevel);
  const out = LEVELS.filter(l => l >= min && slotLeft(npc, l) > 0).map(l => ({ kind: 'slot', level: l, left: slotLeft(npc, l) }));
  if (npc.pact && npc.pact.level >= min && pactLeft(npc) > 0) out.push({ kind: 'pact', level: npc.pact.level, left: pactLeft(npc) });
  return out;
};

export const effectiveUsage = (spell, entry) => (spell.level === 0 ? 'at_will' : entry?.usage || 'slot');
export const makesEffect = spell => !!spell.dur && spell.dur.minutes !== 0;

const pushLog = (n, entry) => { n.log.push(entry); if (n.log.length > LOG_CAP) n.log = n.log.slice(-LOG_CAP); };

/**
 * Cast a spell for an NPC. Returns one of:
 *  { error: 'unknown'|'none-left'|'no-slot'|'bad-level' }
 *  { needsConfirm: effect }   (a concentration spell while already concentrating; pass opts.endConc to proceed)
 *  { npc, level, kind, effectId, endedEffect, left }
 * opts: { level?, kind?: 'slot'|'pact', endConc? }
 */
export const castSpell = (npc, spell, opts = {}, ctx = {}) => {
  const now = ctx.now ?? Date.now(); const makeId = ctx.id || defaultId;
  const n = clone(npc);
  const entry = n.spells.find(s => s.id === spell.id);
  if (!entry) return { error: 'unknown' };
  const usage = effectiveUsage(spell, entry);
  let kind = 'free'; let level = spell.level;
  if (usage === 'per_day') {
    if (entry.used >= entry.perDay) return { error: 'none-left' };
    kind = 'per_day';
  } else if (usage === 'slot') {
    let pick = null;
    if (opts.level != null) {
      const lv = int(opts.level);
      if (lv < spell.level) return { error: 'bad-level' };
      if (opts.kind === 'pact') { if (n.pact && n.pact.level === lv && pactLeft(n) > 0) pick = { kind: 'pact', level: lv }; }
      else if (slotLeft(n, lv) > 0) pick = { kind: 'slot', level: lv };
    } else pick = chooseSlot(n, spell.level);
    if (!pick) return { error: 'no-slot' };
    ({ kind, level } = pick);
  }
  const effect = makesEffect(spell);
  const conc = effect && !!spell.dur.conc;
  const current = conc ? n.effects.find(e => e.conc) : null;
  if (current && !opts.endConc) return { needsConfirm: current };
  // spend
  if (kind === 'per_day') entry.used += 1;
  if (kind === 'slot') n.slots[String(level)].used += 1;
  if (kind === 'pact') n.pact.used += 1;
  let endedEffect = null; let effectId = null;
  if (current) { endedEffect = current; n.effects = n.effects.filter(e => e.id !== current.id); }
  if (effect) {
    const upcast = level > spell.level && spell.level > 0;
    const eff = { id: makeId(), spellId: spell.id, label: spell.name + (upcast ? ` (L${level})` : ''), conc,
      roundsLeft: spell.dur.rounds ?? null, durText: spell.dur.text || '', note: '', startedAt: now };
    n.effects.push(eff); effectId = eff.id;
  }
  pushLog(n, { at: now, action: 'cast', spellId: spell.id, level, kind, effectId, endedEffect });
  n.updatedAt = now;
  return { npc: n, level, kind, effectId, endedEffect, left: kind === 'per_day' ? entry.perDay - entry.used : null };
};

// Manual pip tap: a filled (available) pip spends one, an empty pip restores one.
export const tapPip = (npc, kind, level, filled, ctx = {}) => {
  const n = clone(npc);
  const s = kind === 'pact' ? n.pact : n.slots[String(level)];
  if (!s) return n;
  const prev = s.used;
  s.used = clamp(s.used + (filled ? 1 : -1), 0, s.max);
  if (s.used !== prev) pushLog(n, { at: ctx.now ?? Date.now(), action: 'pip', kind, level: kind === 'pact' ? n.pact.level : level, prev });
  return n;
};

export const addEffect = (npc, { label, rounds = null, conc = false, durText = '', spellId = null }, ctx = {}) => {
  const n = clone(npc); const now = ctx.now ?? Date.now();
  let endedEffect = null;
  if (conc) { endedEffect = n.effects.find(e => e.conc) || null; if (endedEffect) n.effects = n.effects.filter(e => e.id !== endedEffect.id); }
  const r = rounds === '' || rounds == null ? null : Math.max(0, int(rounds));
  const eff = { id: (ctx.id || defaultId)(), spellId, label: String(label || 'Effect'), conc: !!conc, roundsLeft: r,
    durText: durText || (r != null ? `${r} rounds` : ''), note: '', startedAt: now };
  n.effects.push(eff);
  pushLog(n, { at: now, action: 'addEffect', effectId: eff.id, endedEffect });
  return n;
};

export const endEffect = (npc, effectId, ctx = {}) => {
  const n = clone(npc); const eff = n.effects.find(e => e.id === effectId);
  if (!eff) return n;
  n.effects = n.effects.filter(e => e.id !== effectId);
  pushLog(n, { at: ctx.now ?? Date.now(), action: 'end', effect: eff, effectId });
  return n;
};

export const setEffectNote = (npc, effectId, note) => {
  const n = clone(npc); const eff = n.effects.find(e => e.id === effectId);
  if (eff) eff.note = String(note || '');
  return n;
};

// Decrement round-based effects. Returns { npc, expired } (expired = effects that just reached 0).
export const nextRound = (npc, ctx = {}) => {
  const n = clone(npc); const prev = {}; let expired = 0;
  n.effects.forEach(e => {
    if (e.roundsLeft != null && e.roundsLeft > 0) { prev[e.id] = e.roundsLeft; e.roundsLeft -= 1; if (e.roundsLeft === 0) expired += 1; }
  });
  if (Object.keys(prev).length) pushLog(n, { at: ctx.now ?? Date.now(), action: 'round', prev });
  return { npc: n, expired };
};

export const shortRest = (npc, ctx = {}) => {
  const n = clone(npc);
  if (n.pact && n.pact.used) { pushLog(n, { at: ctx.now ?? Date.now(), action: 'short', prev: n.pact.used }); n.pact.used = 0; }
  return n;
};

export const longRest = npc => {
  const n = clone(npc);
  LEVELS.forEach(l => { n.slots[l].used = 0; });
  if (n.pact) n.pact.used = 0;
  n.spells.forEach(s => { s.used = 0; });
  n.effects = []; n.log = [];
  return n;
};

// Revert the last log entry. Returns { npc, entry } (entry null when nothing to undo).
export const undo = npc => {
  const n = clone(npc); const entry = n.log.pop();
  if (!entry) return { npc: n, entry: null };
  const restoreEffect = eff => { if (eff && !n.effects.some(e => e.id === eff.id)) n.effects.push(eff); };
  switch (entry.action) {
    case 'cast': {
      if (entry.kind === 'slot' && n.slots[String(entry.level)]) { const s = n.slots[String(entry.level)]; s.used = Math.max(0, s.used - 1); }
      if (entry.kind === 'pact' && n.pact) n.pact.used = Math.max(0, n.pact.used - 1);
      if (entry.kind === 'per_day') { const sp = n.spells.find(s => s.id === entry.spellId); if (sp) sp.used = Math.max(0, sp.used - 1); }
      if (entry.effectId) n.effects = n.effects.filter(e => e.id !== entry.effectId);
      restoreEffect(entry.endedEffect);
      break;
    }
    case 'pip': {
      const s = entry.kind === 'pact' ? n.pact : n.slots[String(entry.level)];
      if (s) s.used = clamp(entry.prev, 0, s.max);
      break;
    }
    case 'addEffect': n.effects = n.effects.filter(e => e.id !== entry.effectId); restoreEffect(entry.endedEffect); break;
    case 'end': restoreEffect(entry.effect); break;
    case 'round': n.effects.forEach(e => { if (entry.prev && e.id in entry.prev) e.roundsLeft = entry.prev[e.id]; }); break;
    case 'short': if (n.pact) n.pact.used = clamp(entry.prev, 0, n.pact.max); break;
    default: break;
  }
  return { npc: n, entry };
};

// Concentration save DC after taking damage: max(10, floor(damage / 2)), capped at 30.
export const concentrationDc = damage => clamp(Math.max(10, Math.floor(Math.max(0, Number(damage) || 0) / 2)), 10, 30);

// "3/4·2/3" (available/max per level with slots), pact appended as "P2/2".
export const slotSummary = npc => {
  const parts = LEVELS.filter(l => npc.slots[l].max > 0).map(l => `${slotLeft(npc, l)}/${npc.slots[l].max}`);
  if (npc.pact && npc.pact.max > 0) parts.push(`P${pactLeft(npc)}/${npc.pact.max}`);
  return parts.join('·');
};
export const slotMaxSummary = npc => {
  const parts = LEVELS.filter(l => npc.slots[l].max > 0).map(l => npc.slots[l].max);
  let s = parts.join('/');
  if (npc.pact && npc.pact.max > 0) s += `${s ? ' + ' : ''}${npc.pact.max}× pact L${npc.pact.level}`;
  return s;
};

export const shortDur = e => {
  if (e.roundsLeft === 0) return 'Expired';
  if (e.roundsLeft != null && e.roundsLeft <= 100) return `${e.roundsLeft} rd${e.roundsLeft === 1 ? '' : 's'}`;
  return String(e.durText || '').replace(/^Concentration,\s*/i, '').replace(/^up to\s*/i, '') || 'ongoing';
};

export const hslToHex = (h, s, l) => {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12; const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
};

/* =====================================================================================
   Store access
   ===================================================================================== */

let activeId = null;
let editingId = null;
let selfWriting = false;
let lastSig = '';
const ui = { expandedEffect: null, addEffect: false, dmg: {}, picker: false, pickerQ: '', pickerLevel: 'all', casterLevel: '' };
let pending = {}; let pendingTimer = null;

const listNpcs = () => { const a = store.get('npcs'); return Array.isArray(a) ? a.map(normalizeNpc) : []; };
const findNpc = id => (id ? listNpcs().find(n => n.id === id) || null : null);
const prefs = () => { const p = store.get('prefs'); return p && typeof p === 'object' && !Array.isArray(p) ? p : {}; };
const setPref = (k, v) => { store.set('prefs', { ...prefs(), [k]: v }); };

const writeNpcs = list => {
  selfWriting = true;
  try { store.set('npcs', list); } finally { selfWriting = false; }
  refresh({ editorForm: false });
};
const saveNpc = n => {
  n.updatedAt = Date.now();
  const list = listNpcs(); const i = list.findIndex(x => x.id === n.id);
  if (i < 0) list.push(n); else list[i] = n;
  writeNpcs(list);
};

/* =====================================================================================
   Public API
   ===================================================================================== */

export const active = () => findNpc(activeId);
export const knows = spellId => { const n = active(); return !!n && n.spells.some(s => s.id === spellId); };

const spellName = id => getSpell(id)?.name || id;
const shortSave = s => (s ? s.slice(0, 3) : '');
const signed = v => (v >= 0 ? `+${v}` : String(v));
const dotStyle = h => `style="--npc-h:${int(h)}"`;

/* ---------- Theme ---------- */
const applyTheme = n => {
  const root = document.documentElement;
  if (n) { root.style.setProperty('--h', String(n.color)); root.setAttribute('data-npc-active', n.id); }
  else { root.style.removeProperty('--h'); root.removeAttribute('data-npc-active'); }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    if (!meta.dataset.defaultColor) meta.dataset.defaultColor = meta.getAttribute('content') || '#04101f';
    meta.setAttribute('content', n ? hslToHex(n.color, 80, 5) : meta.dataset.defaultColor);
  }
};

const signature = n => (n ? JSON.stringify(n) : '');
const setActive = (id, { persist = true } = {}) => {
  const n = findNpc(id);
  activeId = n ? n.id : null;
  ui.expandedEffect = null; ui.addEffect = false;
  applyTheme(n);
  if (persist && (prefs().activeNpc || null) !== activeId) setPref('activeNpc', activeId);
  lastSig = signature(n);
  renderBar(); renderPanel();
  const chip = document.querySelector(`#npcBar [data-id="${CSS.escape(activeId || '')}"]`);
  chip?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  bus.emit('npc:active', { npc: n });
};

// Re-render after any NPC change and tell the spellbook if the active NPC changed.
const refresh = ({ editorForm = true } = {}) => {
  const n = active();
  if (activeId && !n) { setActive(null); return; }
  if (n) applyTheme(n);
  renderBar(); renderPanel();
  if (!document.getElementById('view-npcs')?.hidden) {
    renderEditorList();
    const form = document.querySelector('.npc-form');
    if (editorForm && !(form && form.contains(document.activeElement) && document.activeElement.matches('input,textarea,select'))) renderEditorForm();
  }
  const sig = signature(n);
  if (sig !== lastSig) { lastSig = sig; bus.emit('npc:change', { npc: n }); }
};

/* =====================================================================================
   Confirm sheet (in-page; never window.confirm)
   ===================================================================================== */
let closeSheet = null;
export const confirmSheet = ({ title, body = '', ok = 'Confirm', cancel = 'Cancel', danger = false }) => new Promise(resolve => {
  closeSheet?.(false);
  const prevFocus = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'npc-sheet-backdrop';
  wrap.innerHTML = `<div class="npc-sheet card" role="alertdialog" aria-modal="true" aria-labelledby="npcSheetTitle">
    <h2 class="card-title" id="npcSheetTitle">${escapeHtml(title)}</h2>
    ${body ? `<p class="npc-sheet-body">${escapeHtml(body)}</p>` : ''}
    <div class="npc-sheet-actions">
      <button type="button" class="button ghost" data-sheet="cancel">${escapeHtml(cancel)}</button>
      <button type="button" class="button ${danger ? 'danger' : 'primary'}" data-sheet="ok">${escapeHtml(ok)}</button>
    </div></div>`;
  const done = v => {
    document.removeEventListener('keydown', onKey, true);
    wrap.remove(); closeSheet = null; prevFocus?.focus?.({ preventScroll: true }); resolve(v);
  };
  const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
  wrap.addEventListener('click', e => {
    const b = e.target.closest('[data-sheet]');
    if (b) done(b.dataset.sheet === 'ok'); else if (e.target === wrap) done(false);
  });
  document.addEventListener('keydown', onKey, true);
  closeSheet = done;
  document.body.append(wrap);
  wrap.querySelector('[data-sheet="ok"]').focus({ preventScroll: true });
});

/* =====================================================================================
   Roster bar
   ===================================================================================== */
const renderBar = () => {
  const el = document.getElementById('npcBar');
  if (!el) return;
  const scroller = el.querySelector('.npc-bar-scroll'); const left = scroller ? scroller.scrollLeft : 0;
  const all = listNpcs(); const roster = all.filter(n => n.inRoster || n.id === activeId);
  const chips = roster.map(n => {
    const conc = n.effects.find(e => e.conc && e.roundsLeft !== 0);
    const others = n.effects.filter(e => !e.conc).length;
    const expired = n.effects.some(e => e.roundsLeft === 0);
    const summary = slotSummary(n);
    const label = [n.name, summary && `slots ${summary}`, conc && `concentrating on ${conc.label}`, others && `${others} other effects`].filter(Boolean).join(', ');
    return `<button type="button" class="npc-chip" data-npc-action="select" data-id="${escapeHtml(n.id)}" ${dotStyle(n.color)}
      aria-pressed="${n.id === activeId}" aria-label="${escapeHtml(label)}">
      <span class="npc-dot${conc ? ' is-conc' : ''}" aria-hidden="true"></span>
      <span class="npc-chip-text"><span class="npc-chip-name">${escapeHtml(n.name)}</span>${summary ? `<span class="npc-chip-slots">${escapeHtml(summary)}</span>` : ''}</span>
      ${others ? `<span class="npc-badge${expired ? ' is-expired' : ''}" aria-hidden="true">${others}</span>` : expired ? '<span class="npc-badge is-expired" aria-hidden="true">!</span>' : ''}
    </button>`;
  }).join('');
  el.innerHTML = `<nav class="npc-bar" aria-label="NPC roster"><div class="npc-bar-scroll">
    <button type="button" class="npc-chip npc-chip-none" data-npc-action="select" data-id="" aria-pressed="${!activeId}">
      <span class="npc-dot npc-dot-none" aria-hidden="true"></span><span class="npc-chip-text"><span class="npc-chip-name">No NPC</span><span class="npc-chip-slots">all spells</span></span></button>
    ${chips}
    <a class="npc-chip npc-chip-add" href="#/npcs" aria-label="Manage NPCs">${all.length ? '+' : '+ Set up NPCs'}</a>
  </div></nav>`;
  const s2 = el.querySelector('.npc-bar-scroll'); if (s2) s2.scrollLeft = left;
};

/* =====================================================================================
   Active NPC panel
   ===================================================================================== */
const pipsHtml = (kind, level, max, used) => {
  let out = '';
  for (let i = 0; i < max; i++) {
    const filled = i < max - used;
    out += `<button type="button" class="npc-pip${filled ? ' is-full' : ''}" data-npc-action="pip" data-kind="${kind}" data-level="${level}" data-filled="${filled ? 1 : 0}"
      aria-label="${kind === 'pact' ? 'Pact' : ordinal(level)} level slot ${i + 1}: ${filled ? 'available, tap to spend' : 'spent, tap to restore'}"></button>`;
  }
  return out;
};

const describeEntry = e => {
  if (!e) return '';
  switch (e.action) {
    case 'cast': return `${spellName(e.spellId)}${e.kind === 'slot' || e.kind === 'pact' ? ` (L${e.level})` : ''}`;
    case 'pip': return 'slot change';
    case 'addEffect': return 'added effect';
    case 'end': return `end ${e.effect?.label || 'effect'}`;
    case 'round': return 'next round';
    case 'short': return 'short rest';
    default: return e.action;
  }
};

const effectChip = e => {
  const expired = e.roundsLeft === 0;
  const open = ui.expandedEffect === e.id;
  const cls = ['npc-effect', e.conc && 'is-conc', expired && 'is-expired', open && 'is-open'].filter(Boolean).join(' ');
  const action = expired ? 'effect-clear' : 'effect-toggle';
  return `<button type="button" class="${cls}" data-npc-action="${action}" data-effect="${escapeHtml(e.id)}" aria-expanded="${open}"
    title="${escapeHtml(expired ? 'Expired: tap to clear' : e.durText)}">
    ${e.conc ? '<span class="npc-conc-mark" aria-label="Concentration">◉</span>' : ''}<span class="npc-effect-label">${escapeHtml(e.label)}</span>
    <span class="npc-effect-dur">${expired ? 'Expired · clear ✕' : escapeHtml(shortDur(e))}</span>${e.note ? `<span class="npc-effect-note">${escapeHtml(e.note)}</span>` : ''}
  </button>`;
};

const effectDetail = (n, e) => {
  const dmg = ui.dmg[e.id] ?? '';
  return `<div class="npc-effect-detail" data-effect-detail="${escapeHtml(e.id)}">
    <div class="npc-effect-detail-head"><strong>${e.conc ? '◉ ' : ''}${escapeHtml(e.label)}</strong><span>${escapeHtml(e.durText || '')}</span></div>
    <label class="label" for="npcNote-${escapeHtml(e.id)}">Note</label>
    <input class="field" id="npcNote-${escapeHtml(e.id)}" data-npc-field="effect-note" data-effect="${escapeHtml(e.id)}" value="${escapeHtml(e.note)}" placeholder="e.g. on the fighter" autocomplete="off">
    ${e.conc ? `<div class="npc-dmg">
      <label class="label" for="npcDmg-${escapeHtml(e.id)}">Took damage</label>
      <div class="npc-dmg-row">
        <input class="field npc-dmg-input" id="npcDmg-${escapeHtml(e.id)}" type="number" inputmode="numeric" min="0" data-npc-field="dmg" data-effect="${escapeHtml(e.id)}" value="${escapeHtml(dmg)}" placeholder="dmg">
        <span class="npc-dmg-dc" data-dc-for="${escapeHtml(e.id)}">Con save DC ${concentrationDc(dmg)}</span>
        <button type="button" class="button small" data-npc-action="conc-pass" data-effect="${escapeHtml(e.id)}">Passed</button>
        <button type="button" class="button small danger" data-npc-action="conc-fail" data-effect="${escapeHtml(e.id)}">Failed</button>
      </div></div>` : ''}
    <div class="npc-effect-detail-actions">
      <button type="button" class="button small danger" data-npc-action="effect-end" data-effect="${escapeHtml(e.id)}">End effect</button>
      <button type="button" class="button small ghost" data-npc-action="effect-toggle" data-effect="${escapeHtml(e.id)}">Close</button>
    </div>
  </div>`;
};

const addEffectForm = () => `<div class="npc-add-effect">
  <div class="npc-add-effect-grid">
    <div><label class="label" for="npcEffLabel">Effect</label><input class="field" id="npcEffLabel" placeholder="e.g. Hunter's Mark" autocomplete="off"></div>
    <div><label class="label" for="npcEffRounds">Rounds</label><input class="field" id="npcEffRounds" type="number" inputmode="numeric" min="0" placeholder="—"></div>
  </div>
  <label class="npc-check"><input type="checkbox" id="npcEffConc"> Concentration</label>
  <div class="npc-effect-detail-actions">
    <button type="button" class="button small primary" data-npc-action="add-effect-save">Add effect</button>
    <button type="button" class="button small ghost" data-npc-action="add-effect-cancel">Cancel</button>
  </div></div>`;

const renderPanel = () => {
  const el = document.getElementById('npcPanel');
  if (!el) return;
  const n = active();
  if (!n) { el.innerHTML = ''; return; }
  const collapsed = !!prefs().npcPanelCollapsed;
  const conc = n.effects.find(e => e.conc);
  const summary = slotSummary(n);
  const last = n.log[n.log.length - 1];
  const head = `<button type="button" class="npc-panel-summary" data-npc-action="toggle-panel" aria-expanded="${!collapsed}">
      <span class="npc-dot${conc && conc.roundsLeft !== 0 ? ' is-conc' : ''}" ${dotStyle(n.color)} aria-hidden="true"></span>
      <span class="npc-panel-name">${escapeHtml(n.name)}</span>
      ${collapsed
        ? `<span class="npc-panel-oneline">DC ${n.saveDc} · ${signed(n.attackBonus)}${summary ? ` · ${escapeHtml(summary)}` : ''}${conc ? ` · <span class="npc-gold">◉ ${escapeHtml(conc.label)} ${escapeHtml(shortDur(conc))}</span>` : ''}${n.effects.length - (conc ? 1 : 0) > 0 ? ` · +${n.effects.length - (conc ? 1 : 0)}` : ''}</span>`
        : `<span class="npc-panel-role">${escapeHtml(n.role)}</span>`}
      <span class="npc-caret" aria-hidden="true">${collapsed ? '▾' : '▴'}</span>
      <span class="sr-only">${collapsed ? 'Expand' : 'Collapse'} NPC panel</span>
    </button>`;
  if (collapsed) { el.innerHTML = `<section class="npc-panel card is-collapsed" aria-label="Active NPC">${head}</section>`; return; }
  const slotRows = LEVELS.filter(l => n.slots[l].max > 0).map(l => `<div class="npc-slot-row">
      <span class="npc-slot-label">${ordinal(l)}</span><span class="npc-pips">${pipsHtml('slot', l, n.slots[l].max, n.slots[l].used)}</span></div>`).join('')
    + (n.pact && n.pact.max > 0 ? `<div class="npc-slot-row is-pact"><span class="npc-slot-label" title="Pact slots (short rest)">Pact ${ordinal(n.pact.level)}</span>
      <span class="npc-pips">${pipsHtml('pact', n.pact.level, n.pact.max, n.pact.used)}</span></div>` : '');
  const perDay = n.spells.filter(s => s.usage === 'per_day' && (getSpell(s.id)?.level ?? 1) > 0);
  const perDayRow = perDay.length ? `<div class="npc-perday">${perDay.map(s => `<span class="npc-perday-item">${escapeHtml(spellName(s.id))} <b>${s.perDay - s.used}/${s.perDay}</b></span>`).join('')}</div>` : '';
  const expandedEff = n.effects.find(e => e.id === ui.expandedEffect);
  el.innerHTML = `<section class="npc-panel card" aria-label="Active NPC">
    ${head}
    <div class="npc-stats">
      <span class="npc-stat"><span>Save DC</span><b>${n.saveDc}</b></span>
      <span class="npc-stat"><span>Spell atk</span><b>${signed(n.attackBonus)}</b></span>
      <span class="npc-stat"><span>Ability</span><b>${escapeHtml(shortSave(n.ability))}</b></span>
      <a class="npc-stat npc-edit-link" href="#/npcs/${encodeURIComponent(n.id)}" aria-label="Edit ${escapeHtml(n.name)}">✎ Edit</a>
    </div>
    ${slotRows ? `<div class="npc-slots">${slotRows}</div>` : '<p class="npc-hint">No spell slots set. Add them in the editor.</p>'}
    ${perDayRow}
    <div class="npc-effects" aria-label="Active effects">
      <span class="label npc-effects-title">Effects</span>
      ${n.effects.map(effectChip).join('')}
      <button type="button" class="npc-effect npc-effect-add" data-npc-action="add-effect-open" aria-expanded="${ui.addEffect}">+ Effect</button>
    </div>
    ${expandedEff ? effectDetail(n, expandedEff) : ''}
    ${ui.addEffect ? addEffectForm() : ''}
    <div class="npc-actions">
      <button type="button" class="button small" data-npc-action="short-rest">Short rest</button>
      <button type="button" class="button small" data-npc-action="long-rest">Long rest</button>
      <button type="button" class="button small" data-npc-action="undo" ${last ? '' : 'disabled'} title="${escapeHtml(last ? `Undo ${describeEntry(last)}` : 'Nothing to undo')}">↶ Undo</button>
      <button type="button" class="button small primary" data-npc-action="next-round">Next round ▸</button>
    </div>
    ${last ? `<p class="npc-undo-hint">Last: ${escapeHtml(describeEntry(last))}</p>` : ''}
  </section>`;
};

/* =====================================================================================
   Cast controls (inside an expanded spell card on the spellbook)
   ===================================================================================== */
export const castControls = spell => {
  const n = active();
  if (!n || !spell) return '';
  const entry = n.spells.find(s => s.id === spell.id);
  const sid = escapeHtml(spell.id); const name = escapeHtml(n.name);
  const meta = [spell.save && `DC ${n.saveDc} ${escapeHtml(shortSave(spell.save))} save`, spell.attack && `${signed(n.attackBonus)} to hit`].filter(Boolean).join(' · ');
  const head = `<div class="npc-cast-head"><span class="npc-dot" aria-hidden="true"></span><strong>${name}</strong>${meta ? `<span class="npc-cast-meta">${meta}</span>` : ''}</div>`;
  if (!entry) {
    const alt = spell.level > 0 ? `<button type="button" class="npc-link" data-npc-action="add-spell" data-spell="${sid}" data-usage="at_will">as at will</button>
      <button type="button" class="npc-link" data-npc-action="add-spell" data-spell="${sid}" data-usage="per_day">as 1/day</button>` : '';
    return `<div class="npc-cast" ${dotStyle(n.color)}>${head}<div class="npc-cast-row">
      <button type="button" class="button primary npc-cast-btn" data-npc-action="add-spell" data-spell="${sid}" data-usage="${spell.level === 0 ? 'at_will' : 'slot'}">+ Add to ${name}</button>${alt}</div></div>`;
  }
  const usage = effectiveUsage(spell, entry);
  let row = '';
  if (usage === 'at_will') {
    row = `<button type="button" class="button primary npc-cast-btn" data-npc-action="cast" data-spell="${sid}">Cast</button><span class="npc-cast-note">${spell.level === 0 ? 'Cantrip' : 'At will'}</span>`;
  } else if (usage === 'per_day') {
    const left = entry.perDay - entry.used;
    row = `<button type="button" class="button primary npc-cast-btn" data-npc-action="cast" data-spell="${sid}" ${left > 0 ? '' : 'disabled'}>${left > 0 ? `Cast (${left}/${entry.perDay} left)` : `None left (0/${entry.perDay})`}</button>`;
  } else {
    const pick = chooseSlot(n, spell.level);
    const opts = slotOptions(n, spell.level);
    row = pick
      ? `<button type="button" class="button primary npc-cast-btn" data-npc-action="cast" data-spell="${sid}">Cast · ${pick.kind === 'pact' ? 'Pact ' : ''}L${pick.level}</button>
        ${opts.length > 1 || (opts[0] && opts[0].level !== spell.level) ? `<div class="npc-upcast" role="group" aria-label="Cast at slot level">${opts.map(o => `<button type="button" class="button small${o.kind === pick.kind && o.level === pick.level ? ' is-default' : ''}"
          data-npc-action="cast" data-spell="${sid}" data-level="${o.level}" data-kind="${o.kind}">${o.kind === 'pact' ? 'Pact ' : ''}L${o.level} (${o.left})</button>`).join('')}</div>` : ''}`
      : `<button type="button" class="button npc-cast-btn" disabled>No slots left</button>`;
  }
  const conc = spell.dur?.conc ? n.effects.find(e => e.conc) : null;
  return `<div class="npc-cast" ${dotStyle(n.color)}>${head}<div class="npc-cast-row">${row}</div>
    ${conc ? `<p class="npc-cast-warn">◉ Concentrating on ${escapeHtml(conc.label)}: casting ends it.</p>` : ''}
    <button type="button" class="npc-link npc-link-remove" data-npc-action="remove-spell" data-spell="${sid}">Remove from ${name}</button></div>`;
};

const doCast = async (spellId, level, kind) => {
  const n = active(); const spell = getSpell(spellId);
  if (!n || !spell) return;
  const opts = { level: level === undefined || level === '' ? undefined : int(level), kind: kind || undefined };
  let res = castSpell(n, spell, opts, { id: uid });
  if (res.needsConfirm) {
    const ok = await confirmSheet({ title: `End concentration on ${res.needsConfirm.label}?`,
      body: `${n.name} is concentrating on ${res.needsConfirm.label}. Casting ${spell.name} ends it.`, ok: `End it & cast ${spell.name}` });
    if (!ok) return;
    const fresh = active(); if (!fresh) return;
    res = castSpell(fresh, spell, { ...opts, endConc: true }, { id: uid });
  }
  if (res.error) { toast(res.error === 'no-slot' ? `${n.name} has no slot for ${spell.name}` : res.error === 'none-left' ? `No uses of ${spell.name} left` : `Can't cast ${spell.name}`); return; }
  saveNpc(res.npc);
  const lvl = res.kind === 'slot' || res.kind === 'pact' ? ` at level ${res.level}${res.kind === 'pact' ? ' (pact)' : ''}` : '';
  const left = res.kind === 'per_day' ? ` (${res.left} left today)` : '';
  toast(`${n.name} cast ${spell.name}${lvl}${left}${res.endedEffect ? ` · ended ${res.endedEffect.label}` : ''}`);
};

const addSpellTo = (n, spellId, usage) => {
  if (!n || n.spells.some(s => s.id === spellId)) return n;
  const spell = getSpell(spellId);
  const u = usage || (spell && spell.level === 0 ? 'at_will' : 'slot');
  n.spells.push({ id: spellId, usage: u, perDay: 1, used: 0 });
  return n;
};

/* =====================================================================================
   Editor view (#/npcs, #/npcs/<id>)
   ===================================================================================== */
const editorRoot = () => document.getElementById('view-npcs');

export const renderEditor = id => {
  const root = editorRoot();
  if (!root) return;
  flushPending();
  if ((id || null) !== editingId) { ui.picker = false; ui.pickerQ = ''; ui.pickerLevel = 'all'; ui.casterLevel = ''; }
  editingId = id || null;
  root.innerHTML = `<div class="npc-editor${editingId ? ' has-form' : ''}">
    <aside class="npc-list" aria-label="NPC list"></aside>
    <section class="npc-form-wrap" aria-label="Edit NPC"></section></div>`;
  renderEditorList(); renderEditorForm();
};

const renderEditorList = () => {
  const el = editorRoot()?.querySelector('.npc-list');
  if (!el) return;
  const all = listNpcs();
  el.innerHTML = `<div class="npc-list-head"><h2 class="card-title">NPCs</h2>
      <button type="button" class="button primary small" data-npc-action="ed-new">+ New NPC</button></div>
    ${all.length ? '' : '<div class="empty">No NPCs yet. Create one, give it spell slots and spells, then pick it from the roster bar on the Spells page.</div>'}
    ${all.map(n => `<article class="npc-card card${n.id === editingId ? ' is-current' : ''}" ${dotStyle(n.color)}>
      <a class="npc-card-main" href="#/npcs/${encodeURIComponent(n.id)}">
        <span class="npc-card-name">${escapeHtml(n.name)}${n.id === activeId ? ' <span class="npc-card-active">active</span>' : ''}</span>
        <span class="npc-card-role">${escapeHtml(n.role || '—')}</span>
        <span class="npc-card-meta">${n.spells.length} spell${n.spells.length === 1 ? '' : 's'}${slotMaxSummary(n) ? ` · slots ${escapeHtml(slotMaxSummary(n))}` : ''}</span>
      </a>
      <div class="npc-card-actions">
        <button type="button" class="chip" data-npc-action="ed-roster" data-id="${escapeHtml(n.id)}" aria-pressed="${n.inRoster}">${n.inRoster ? '✓ In roster' : 'In roster'}</button>
        <button type="button" class="button small ghost" data-npc-action="ed-duplicate" data-id="${escapeHtml(n.id)}">Duplicate</button>
        <button type="button" class="button small danger" data-npc-action="ed-delete" data-id="${escapeHtml(n.id)}">Delete</button>
      </div></article>`).join('')}`;
};

const stepper = (action, level, value, label) => `<div class="npc-stepper">
  <span class="npc-stepper-label">${label}</span>
  <button type="button" class="button small ghost" data-npc-action="${action}" data-level="${level}" data-delta="-1" aria-label="Fewer ${label}">−</button>
  <span class="npc-stepper-value">${value}</span>
  <button type="button" class="button small ghost" data-npc-action="${action}" data-level="${level}" data-delta="1" aria-label="More ${label}">+</button></div>`;

const spellListHtml = n => {
  if (!n.spells.length) return '<p class="npc-hint">No spells yet.</p>';
  const rows = n.spells.map(s => ({ s, sp: getSpell(s.id) }))
    .sort((a, b) => (a.sp?.level ?? 99) - (b.sp?.level ?? 99) || spellName(a.s.id).localeCompare(spellName(b.s.id)));
  const groups = new Map();
  rows.forEach(r => { const k = r.sp ? r.sp.level : -1; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
  return [...groups.entries()].map(([lvl, items]) => `<div class="npc-spell-group">
    <h4 class="label">${lvl < 0 ? 'Unknown spells' : escapeHtml(levelLabel(lvl))}</h4>
    ${items.map(({ s, sp }) => `<div class="npc-spell-row">
      <span class="npc-spell-name">${escapeHtml(sp?.name || s.id)}${sp?.dur?.conc ? ' <span class="npc-gold" title="Concentration">◉</span>' : ''}</span>
      ${sp && sp.level === 0 ? '<span class="npc-hint">at will</span>' : `<select class="field npc-usage" data-npc-field="usage" data-spell="${escapeHtml(s.id)}" aria-label="Usage for ${escapeHtml(sp?.name || s.id)}">
        <option value="slot"${s.usage === 'slot' ? ' selected' : ''}>Slot</option>
        <option value="at_will"${s.usage === 'at_will' ? ' selected' : ''}>At will</option>
        <option value="per_day"${s.usage === 'per_day' ? ' selected' : ''}>Per day</option></select>
      ${s.usage === 'per_day' ? `<input class="field npc-perday-input" type="number" inputmode="numeric" min="1" max="20" value="${s.perDay}" data-npc-field="perDay" data-spell="${escapeHtml(s.id)}" aria-label="Uses per day">` : ''}`}
      <button type="button" class="button small ghost npc-x" data-npc-action="ed-remove-spell" data-spell="${escapeHtml(s.id)}" aria-label="Remove ${escapeHtml(sp?.name || s.id)}">✕</button>
    </div>`).join('')}</div>`).join('');
};

const pickerResultsHtml = n => {
  const q = ui.pickerQ.trim().toLowerCase();
  const lv = ui.pickerLevel;
  const known = new Set(n.spells.map(s => s.id));
  let list = allSpells().filter(s => (lv === 'all' || String(s.level) === lv) && (!q || s.name.toLowerCase().includes(q) || (q.length > 2 && (s.search || '').includes(q))));
  if (q) list = list.sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || a.level - b.level || a.name.localeCompare(b.name));
  const total = list.length; list = list.slice(0, 80);
  if (!total) return '<p class="npc-hint">No spells match.</p>';
  return list.map(s => `<div class="npc-pick-row">
      <span class="npc-pick-name">${escapeHtml(s.name)}<small>${escapeHtml(levelLabel(s.level))} · ${escapeHtml(s.school)}${s.dur?.conc ? ' · conc.' : ''}</small></span>
      <button type="button" class="button small${known.has(s.id) ? ' ghost' : ' primary'}" data-npc-action="picker-add" data-spell="${escapeHtml(s.id)}" aria-pressed="${known.has(s.id)}">${known.has(s.id) ? '✓ Added' : '+ Add'}</button>
    </div>`).join('') + (total > 80 ? `<p class="npc-hint">${total - 80} more. Refine the search.</p>` : '');
};

const pickerHtml = n => `<div class="npc-picker">
  <div class="npc-picker-head">
    <input class="field" type="search" data-npc-field="picker-q" value="${escapeHtml(ui.pickerQ)}" placeholder="Search spells…" aria-label="Search spells" autocomplete="off">
    <button type="button" class="button small ghost" data-npc-action="picker-close">Done</button>
  </div>
  <div class="npc-picker-levels" role="group" aria-label="Level filter">
    ${['all', '0', ...LEVELS.map(String)].map(l => `<button type="button" class="chip" data-npc-action="picker-level" data-level="${l}" aria-pressed="${ui.pickerLevel === l}">${l === 'all' ? 'All' : l === '0' ? 'Cantrip' : l}</button>`).join('')}
  </div>
  <div class="npc-picker-results">${pickerResultsHtml(n)}</div></div>`;

const renderEditorForm = () => {
  const el = editorRoot()?.querySelector('.npc-form-wrap');
  if (!el) return;
  if (!editingId) { el.innerHTML = '<div class="empty npc-form-empty">Select an NPC to edit, or create a new one.</div>'; return; }
  const n = findNpc(editingId);
  if (!n) { el.innerHTML = '<div class="empty">That NPC no longer exists. <a href="#/npcs">Back to NPCs</a></div>'; return; }
  const id = escapeHtml(n.id);
  el.innerHTML = `<div class="npc-form card" ${dotStyle(n.color)}>
    <div class="npc-form-top">
      <a class="button small ghost npc-back" href="#/npcs">← All NPCs</a>
      <button type="button" class="button small primary" data-npc-action="ed-play" data-id="${id}">Use in play ▸</button>
      <button type="button" class="button small ghost" data-npc-action="ed-duplicate" data-id="${id}">Duplicate</button>
    </div>
    <div class="npc-form-grid">
      <div><label class="label" for="npcName">Name</label><input class="field" id="npcName" data-npc-field="name" value="${escapeHtml(n.name)}" autocomplete="off"></div>
      <div><label class="label" for="npcRole">Role</label><input class="field" id="npcRole" data-npc-field="role" value="${escapeHtml(n.role)}" placeholder="e.g. Sea hag, cult leader" autocomplete="off"></div>
    </div>

    <fieldset class="npc-fieldset"><legend class="label">Colour</legend>
      <div class="npc-swatches" role="group" aria-label="Colour">
        ${PALETTE.map(p => `<button type="button" class="npc-swatch" data-npc-action="ed-color" data-hue="${p.hue}" ${dotStyle(p.hue)} aria-pressed="${n.color === p.hue}" aria-label="${p.name}" title="${p.name}"></button>`).join('')}
      </div>
      <input class="npc-hue" type="range" min="0" max="359" value="${n.color}" data-npc-field="color" aria-label="Custom hue" style="--npc-h:${n.color}">
    </fieldset>

    <fieldset class="npc-fieldset"><legend class="label">Spellcasting</legend>
      <div class="npc-form-grid npc-form-grid-3">
        <div><label class="label" for="npcAbility">Ability</label><select class="field" id="npcAbility" data-npc-field="ability">
          ${ABILITIES.map(a => `<option${a === n.ability ? ' selected' : ''}>${a}</option>`).join('')}</select></div>
        <div><label class="label" for="npcDc">Save DC</label><input class="field" id="npcDc" type="number" inputmode="numeric" data-npc-field="saveDc" value="${n.saveDc}"></div>
        <div><label class="label" for="npcAtk">Attack bonus</label><input class="field" id="npcAtk" type="number" inputmode="numeric" data-npc-field="attackBonus" value="${n.attackBonus}"></div>
      </div>
    </fieldset>

    <fieldset class="npc-fieldset"><legend class="label">Spell slots</legend>
      <div class="npc-quickfill">
        <label class="label" for="npcCasterLvl">Full-caster level quick fill</label>
        <div class="npc-quickfill-row"><select class="field" id="npcCasterLvl" data-npc-field="caster-level">
          <option value="">Choose…</option>${Array.from({ length: 20 }, (_, i) => `<option value="${i + 1}"${ui.casterLevel === String(i + 1) ? ' selected' : ''}>Level ${i + 1} · ${FULL_CASTER[i + 1].join('/')}</option>`).join('')}</select>
          <button type="button" class="button small" data-npc-action="ed-fill">Fill</button></div>
      </div>
      <div class="npc-steppers">${LEVELS.map(l => stepper('ed-slot', l, n.slots[l].max, ordinal(l))).join('')}</div>
    </fieldset>

    <fieldset class="npc-fieldset"><legend class="label">Pact magic (short rest)</legend>
      <div class="npc-form-grid">
        <div><label class="label" for="npcPactLvl">Pact slot level</label><select class="field" id="npcPactLvl" data-npc-field="pact-level">
          <option value="0"${!n.pact ? ' selected' : ''}>None</option>${[1, 2, 3, 4, 5].map(l => `<option value="${l}"${n.pact?.level === l ? ' selected' : ''}>${ordinal(l)}</option>`).join('')}</select></div>
        <div><label class="label" for="npcWarlock">Warlock level quick fill</label><select class="field" id="npcWarlock" data-npc-field="warlock-level">
          <option value="">Choose…</option>${Array.from({ length: 20 }, (_, i) => `<option value="${i + 1}">Level ${i + 1} · ${PACT_TABLE[i + 1][0]}× L${PACT_TABLE[i + 1][1]}</option>`).join('')}</select></div>
      </div>
      ${n.pact ? `<div class="npc-steppers">${stepper('ed-pact', n.pact.level, n.pact.max, 'Pact slots')}</div>` : ''}
    </fieldset>

    <fieldset class="npc-fieldset"><legend class="label">Spells (${n.spells.length})</legend>
      <div class="npc-spells">${spellListHtml(n)}</div>
      ${ui.picker ? pickerHtml(n) : '<button type="button" class="button" data-npc-action="picker-open">+ Add spells</button>'}
      <p class="npc-hint">Tip: you can also add spells straight from any spell card on the Spells page while this NPC is active.</p>
    </fieldset>

    <div><label class="label" for="npcNotes">Notes</label><textarea class="field npc-notes" id="npcNotes" data-npc-field="notes" placeholder="Tactics, personality, stat block page…">${escapeHtml(n.notes)}</textarea></div>
    <p class="status" data-npc-status></p>
  </div>`;
};

const setStatus = msg => { const s = document.querySelector('[data-npc-status]'); if (s) s.textContent = msg; };

// Debounced text fields from the editor form.
const flushPending = () => {
  clearTimeout(pendingTimer); pendingTimer = null;
  const id = pending.__id; const fields = { ...pending }; pending = {};
  delete fields.__id;
  if (!id || !Object.keys(fields).length) return;
  const n = findNpc(id); if (!n) return;
  Object.assign(n, fields);
  saveNpc(normalizeNpc(n));
  setStatus('Saved');
};
const queueField = (field, value) => {
  if (pending.__id && pending.__id !== editingId) flushPending();
  pending.__id = editingId; pending[field] = value;
  clearTimeout(pendingTimer); pendingTimer = setTimeout(flushPending, 400);
  setStatus('Saving…');
};
// Immediate edit of the NPC being edited.
const editNpc = fn => {
  flushPending();
  const n = findNpc(editingId); if (!n) return;
  const out = fn(n) || n;
  saveNpc(normalizeNpc(out));
  renderEditorForm();
  setStatus('Saved');
};

/* =====================================================================================
   Event handling (delegated on document)
   ===================================================================================== */
const onAction = async (action, el) => {
  const d = el.dataset;
  switch (action) {
    /* roster + panel */
    case 'select': setActive(d.id && d.id === activeId ? null : d.id || null); break;
    case 'toggle-panel': setPref('npcPanelCollapsed', !prefs().npcPanelCollapsed); renderPanel(); break;
    case 'pip': { const n = active(); if (n) saveNpc(tapPip(n, d.kind, int(d.level), d.filled === '1')); break; }
    case 'short-rest': { const n = active(); if (!n) break; saveNpc(shortRest(n)); toast(n.pact ? `${n.name}: pact slots restored` : `${n.name} took a short rest`); break; }
    case 'long-rest': {
      const n = active(); if (!n) break;
      const ok = await confirmSheet({ title: `Long rest for ${n.name}?`,
        body: `Restores all spell slots and daily uses${n.effects.length ? `, ends ${n.effects.length} active effect${n.effects.length === 1 ? '' : 's'}` : ''} and clears the undo history.`, ok: 'Long rest' });
      if (!ok) break;
      const fresh = active(); if (!fresh) break;
      saveNpc(longRest(fresh)); ui.expandedEffect = null; toast(`${n.name} is fully rested`); break;
    }
    case 'undo': {
      const n = active(); if (!n) break;
      const { npc, entry } = undo(n);
      if (!entry) { toast('Nothing to undo'); break; }
      saveNpc(npc); toast(`Undid ${describeEntry(entry)}`); break;
    }
    case 'next-round': {
      const list = listNpcs(); let expired = 0; let touched = 0;
      const out = list.map(n => {
        if (!n.inRoster && n.id !== activeId) return n;
        const r = nextRound(n); expired += r.expired;
        if (r.npc.log.length !== n.log.length || r.expired) { touched += 1; r.npc.updatedAt = Date.now(); }
        return r.npc;
      });
      writeNpcs(out);
      toast(`Next round${touched ? '' : ' (no round-based effects)'}${expired ? ` · ${expired} effect${expired === 1 ? '' : 's'} expired` : ''}`);
      break;
    }
    case 'effect-toggle': ui.expandedEffect = ui.expandedEffect === d.effect ? null : d.effect; ui.addEffect = false; renderPanel(); break;
    case 'effect-clear':
    case 'effect-end': {
      const n = active(); if (!n) break; const eff = n.effects.find(e => e.id === d.effect);
      if (ui.expandedEffect === d.effect) ui.expandedEffect = null;
      saveNpc(endEffect(n, d.effect)); if (eff) toast(`${eff.label} ${action === 'effect-clear' ? 'cleared' : 'ended'}`); break;
    }
    case 'conc-pass': ui.dmg[d.effect] = ''; ui.expandedEffect = null; renderPanel(); toast('Concentration holds'); break;
    case 'conc-fail': {
      const n = active(); if (!n) break; const eff = n.effects.find(e => e.id === d.effect);
      ui.dmg[d.effect] = ''; ui.expandedEffect = null;
      saveNpc(endEffect(n, d.effect)); if (eff) toast(`${n.name} lost concentration on ${eff.label}`); break;
    }
    case 'add-effect-open': ui.addEffect = !ui.addEffect; ui.expandedEffect = null; renderPanel(); if (ui.addEffect) document.getElementById('npcEffLabel')?.focus(); break;
    case 'add-effect-cancel': ui.addEffect = false; renderPanel(); break;
    case 'add-effect-save': {
      const n = active(); if (!n) break;
      const label = document.getElementById('npcEffLabel')?.value.trim();
      const rounds = document.getElementById('npcEffRounds')?.value;
      const conc = !!document.getElementById('npcEffConc')?.checked;
      if (!label) { document.getElementById('npcEffLabel')?.focus(); toast('Name the effect'); break; }
      const cur = conc ? n.effects.find(e => e.conc) : null;
      if (cur && !(await confirmSheet({ title: `End concentration on ${cur.label}?`, body: `${n.name} can only concentrate on one effect.`, ok: 'End it & add' }))) break;
      const fresh = active(); if (!fresh) break;
      ui.addEffect = false;
      saveNpc(addEffect(fresh, { label, rounds, conc }, { id: uid })); break;
    }
    /* spell cards */
    case 'cast': await doCast(d.spell, d.level, d.kind); break;
    case 'add-spell': {
      const n = active(); if (!n) break;
      saveNpc(addSpellTo(n, d.spell, d.usage));
      toast(`${spellName(d.spell)} added to ${n.name}${d.usage === 'per_day' ? ' (1/day)' : d.usage === 'at_will' && getSpell(d.spell)?.level ? ' (at will)' : ''}`); break;
    }
    case 'remove-spell': {
      const n = active(); if (!n) break;
      n.spells = n.spells.filter(s => s.id !== d.spell); saveNpc(n); toast(`${spellName(d.spell)} removed from ${n.name}`); break;
    }
    /* editor */
    case 'ed-new': {
      flushPending();
      const list = listNpcs(); const n = createNpc(list, {}, { id: uid });
      list.push(n); writeNpcs(list); location.hash = `#/npcs/${encodeURIComponent(n.id)}`;
      setTimeout(() => { const i = document.getElementById('npcName'); i?.focus(); i?.select(); }, 60); break;
    }
    case 'ed-duplicate': {
      flushPending();
      const list = listNpcs(); const src = list.find(n => n.id === d.id); if (!src) break;
      const n = duplicateNpc(src, list, { id: uid }); list.push(n); writeNpcs(list);
      toast(`Duplicated ${src.name}`); location.hash = `#/npcs/${encodeURIComponent(n.id)}`; break;
    }
    case 'ed-delete': {
      flushPending();
      const src = findNpc(d.id); if (!src) break;
      if (!(await confirmSheet({ title: `Delete ${src.name}?`, body: 'This removes the NPC, its spells and its tracked state. It cannot be undone.', ok: 'Delete', danger: true }))) break;
      writeNpcs(listNpcs().filter(n => n.id !== d.id));
      if (activeId === d.id) setActive(null);
      toast(`${src.name} deleted`);
      if (editingId === d.id) location.hash = '#/npcs'; else renderEditorList();
      break;
    }
    case 'ed-roster': {
      flushPending();
      const n = findNpc(d.id); if (!n) break; n.inRoster = !n.inRoster; saveNpc(n); renderEditorList(); break;
    }
    case 'ed-play': flushPending(); setActive(d.id); location.hash = '#/spells'; break;
    case 'ed-color': editNpc(n => { n.color = int(d.hue); }); break;
    case 'ed-slot': editNpc(n => { const s = n.slots[d.level]; s.max = clamp(s.max + int(d.delta), 0, 20); s.used = Math.min(s.used, s.max); }); break;
    case 'ed-pact': editNpc(n => { if (n.pact) { n.pact.max = clamp(n.pact.max + int(d.delta), 0, 9); n.pact.used = Math.min(n.pact.used, n.pact.max); } }); break;
    case 'ed-fill': {
      const lvl = int(document.getElementById('npcCasterLvl')?.value);
      if (!lvl) { toast('Choose a caster level first'); break; }
      editNpc(n => applyCasterLevel(n, lvl)); toast(`Slots set for a level ${lvl} caster`); break;
    }
    case 'ed-remove-spell': editNpc(n => { n.spells = n.spells.filter(s => s.id !== d.spell); }); break;
    case 'picker-open': ui.picker = true; renderEditorForm(); document.querySelector('[data-npc-field="picker-q"]')?.focus(); break;
    case 'picker-close': ui.picker = false; renderEditorForm(); break;
    case 'picker-level': ui.pickerLevel = d.level; renderPickerParts(true); break;
    case 'picker-add': {
      flushPending();
      const n = findNpc(editingId); if (!n) break;
      if (n.spells.some(s => s.id === d.spell)) n.spells = n.spells.filter(s => s.id !== d.spell); else addSpellTo(n, d.spell);
      saveNpc(n);
      const sp = editorRoot()?.querySelector('.npc-spells'); if (sp) sp.innerHTML = spellListHtml(n);
      const legend = editorRoot()?.querySelectorAll('.npc-fieldset legend'); legend?.forEach(l => { if (/^Spells/.test(l.textContent)) l.textContent = `Spells (${n.spells.length})`; });
      renderPickerParts(false); break;
    }
    default: break;
  }
};

const renderPickerParts = levels => {
  const n = findNpc(editingId); if (!n) return;
  const res = editorRoot()?.querySelector('.npc-picker-results'); if (res) res.innerHTML = pickerResultsHtml(n);
  if (levels) editorRoot()?.querySelectorAll('[data-npc-action="picker-level"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.level === ui.pickerLevel)));
};

const onClick = e => {
  const el = e.target.closest('[data-npc-action]');
  if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
  if (el.tagName === 'A') return; // plain links navigate
  // Keep spell-card handlers (expand/collapse) from also reacting to NPC buttons inside the card.
  e.stopPropagation(); e.preventDefault();
  onAction(el.dataset.npcAction, el).catch(err => { console.error(err); toast('Something went wrong'); });
};

const onInput = e => {
  const el = e.target.closest('[data-npc-field]');
  if (!el) return;
  const f = el.dataset.npcField;
  if (f === 'dmg') {
    ui.dmg[el.dataset.effect] = el.value;
    const dc = document.querySelector(`[data-dc-for="${CSS.escape(el.dataset.effect)}"]`);
    if (dc) dc.textContent = `Con save DC ${concentrationDc(el.value)}`;
    return;
  }
  if (f === 'picker-q') { ui.pickerQ = el.value; renderPickerParts(false); return; }
  if (!editingId || !el.closest('.npc-form')) return;
  if (['name', 'role', 'notes'].includes(f)) queueField(f, el.value);
  else if (f === 'saveDc' || f === 'attackBonus') { if (el.value !== '' && el.value !== '-') queueField(f, int(el.value)); }
  else if (f === 'color') {
    const h = int(el.value); el.style.setProperty('--npc-h', h);
    el.closest('.npc-form')?.style.setProperty('--npc-h', h);
    queueField('color', h);
  }
};

const onChange = e => {
  const el = e.target.closest('[data-npc-field]');
  if (!el) return;
  const f = el.dataset.npcField;
  if (f === 'effect-note') { const n = active(); if (n) saveNpc(setEffectNote(n, el.dataset.effect, el.value)); return; }
  if (!editingId || !el.closest('.npc-form')) return;
  switch (f) {
    case 'ability': editNpc(n => { n.ability = el.value; }); break;
    case 'color': flushPending(); renderEditorForm(); break;
    case 'caster-level': ui.casterLevel = el.value; break;
    case 'pact-level': editNpc(n => {
      const lv = int(el.value);
      n.pact = lv ? { level: lv, max: n.pact?.max || 1, used: Math.min(n.pact?.used || 0, n.pact?.max || 1) } : null;
    }); break;
    case 'warlock-level': { const lv = int(el.value); if (lv) { editNpc(n => applyPactLevel(n, lv)); toast(`Pact slots set for warlock level ${lv}`); } break; }
    case 'usage': editNpc(n => { const s = n.spells.find(x => x.id === el.dataset.spell); if (s) { s.usage = el.value; s.used = 0; } }); break;
    case 'perDay': editNpc(n => { const s = n.spells.find(x => x.id === el.dataset.spell); if (s) { s.perDay = clamp(int(el.value, 1), 1, 20); s.used = Math.min(s.used, s.perDay); } }); break;
    case 'name': case 'role': case 'notes': case 'saveDc': case 'attackBonus': flushPending(); break;
    default: break;
  }
};

/* =====================================================================================
   Init
   ===================================================================================== */
let inited = false;
export const init = () => {
  if (inited) return; inited = true;
  document.addEventListener('click', onClick, true);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.id === 'npcEffLabel') { e.preventDefault(); document.querySelector('[data-npc-action="add-effect-save"]')?.click(); }
  });
  window.addEventListener('pagehide', flushPending);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushPending(); });

  bus.on('store:change', ({ key } = {}) => {
    if (key === 'npcs') { if (!selfWriting) refresh(); }
    else if (key === 'prefs') {
      const want = prefs().activeNpc || null;
      if (want !== activeId && findNpc(want) !== null) setActive(want, { persist: false });
      else if (!want && activeId) setActive(null, { persist: false });
      else renderPanel();
    }
  });
  bus.on('data:ready', () => { renderPanel(); if (!editorRoot()?.hidden) renderEditorForm(); });
  bus.on('route', r => { if (r?.view === 'npcs') renderEditor(r.id); });

  // Keep the bar's height available to other sticky elements (spellbook toolbar can offset by --npc-bar-h).
  const bar = document.getElementById('npcBar');
  if (bar && 'ResizeObserver' in window) {
    new ResizeObserver(() => document.documentElement.style.setProperty('--npc-bar-h', `${bar.hidden ? 0 : bar.offsetHeight}px`)).observe(bar);
  }

  const want = prefs().activeNpc || null;
  activeId = findNpc(want) ? want : null;
  applyTheme(active());
  lastSig = signature(active());
  renderBar(); renderPanel();
  if (activeId) bus.emit('npc:active', { npc: active() });
};
