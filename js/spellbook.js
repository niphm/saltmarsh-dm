// Spellbook view: spell list, multi-filter, search, sort, URL hash state. See docs/ARCHITECTURE.md.
import { allSpells, levelLabel } from './data.js';
import { structureStatBlock } from './spellparse.js';
import { bus, escapeHtml, formatText, toast } from './bus.js';
import * as npc from './npc.js';

const LS_KEY = 'dm.spellbook.last';
const SORTS = ['level', 'name', 'school'];

const title = v => String(v).replace(/(^|[\s-])\w/g, c => c.toUpperCase());
const SAVE_LBL = { str: 'Str', dex: 'Dex', con: 'Con', int: 'Int', wis: 'Wis', cha: 'Cha' };

// Filter groups. `values` = fixed order (only those occurring in data are shown); `dynamic` = values come from data.
export const GROUPS = [
  { key: 'level', label: 'Level', primary: true, values: ['cantrip', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
    lbl: v => (v === 'cantrip' ? 'Cantrip' : v), active: v => (v === 'cantrip' ? 'Cantrip' : `Level ${v}`) },
  { key: 'class', label: 'Class', primary: true, dynamic: true, lbl: title },
  { key: 'dmg', label: 'Damage type', primary: true, dynamic: true, lbl: title, active: v => `${title(v)} damage` },
  { key: 'school', label: 'School', primary: true, dynamic: true, lbl: title },
  { key: 'conc', label: 'Concentration', primary: true, values: ['yes', 'no'],
    lbl: v => (v === 'yes' ? 'Concentration' : 'Not concentration') },
  { key: 'cast', label: 'Casting time', values: ['action', 'bonus', 'reaction', 'longer'],
    lbl: v => ({ action: 'Action', bonus: 'Bonus Action', reaction: 'Reaction', longer: '1 min+' }[v]),
    active: v => (v === 'longer' ? 'Cast 1 min+' : { action: 'Action', bonus: 'Bonus Action', reaction: 'Reaction' }[v]) },
  { key: 'ritual', label: 'Ritual', values: ['yes', 'no'], lbl: v => (v === 'yes' ? 'Ritual' : 'Not ritual') },
  { key: 'save', label: 'Saving throw', values: ['str', 'dex', 'con', 'int', 'wis', 'cha'],
    lbl: v => SAVE_LBL[v], active: v => `${SAVE_LBL[v]} save` },
  { key: 'atk', label: 'Attack roll', values: ['melee', 'ranged'], lbl: title, active: v => `${title(v)} attack` },
  { key: 'comp', label: 'Components', values: ['v', 's', 'm', 'costly', 'consumed'],
    lbl: v => ({ v: 'Verbal', s: 'Somatic', m: 'Material', costly: 'Costly', consumed: 'Consumed' }[v]),
    active: v => ({ v: 'Verbal', s: 'Somatic', m: 'Material', costly: 'Costly material', consumed: 'Consumed material' }[v]) },
  { key: 'range', label: 'Range', values: ['self', 'touch', 'short', 'medium', 'long'],
    lbl: v => ({ self: 'Self', touch: 'Touch', short: '≤30 ft', medium: '31–120 ft', long: '120 ft+' }[v]),
    active: v => `Range ${({ self: 'Self', touch: 'Touch', short: '≤30 ft', medium: '31–120 ft', long: '120 ft+' }[v])}` },
  { key: 'dur', label: 'Duration', values: ['instant', 'minute', 'under-hour', 'hour-plus', 'dispelled', 'special'],
    lbl: v => ({ instant: 'Instant', minute: '≤1 min', 'under-hour': '<1 hr', 'hour-plus': '1 hr+', dispelled: 'Until dispelled', special: 'Special' }[v]),
    active: v => `Duration ${({ instant: 'Instant', minute: '≤1 min', 'under-hour': '<1 hr', 'hour-plus': '1 hr+', dispelled: 'Until dispelled', special: 'Special' }[v])}` },
  { key: 'src', label: 'Source', values: ['missing', 'srd', 'phb', 'homebrew'], lbl: v => ({ missing: 'Needs text', srd: 'SRD', phb: 'PHB 2024', homebrew: 'Homebrew' }[v]) }
];
const GROUP = Object.fromEntries(GROUPS.map(g => [g.key, g]));
const FILTER_KEYS = [...GROUPS.map(g => g.key), 'npc'];

// ---------- pure helpers (exported for tests) ----------

/** Values per group that actually occur in `spells`, in display order. */
export const groupValues = spells => {
  const seen = Object.fromEntries(GROUPS.map(g => [g.key, new Set()]));
  spells.forEach(s => GROUPS.forEach(g => (s.tags[g.key] || []).forEach(v => seen[g.key].add(v))));
  return Object.fromEntries(GROUPS.map(g => [g.key,
    g.dynamic ? [...seen[g.key]].sort() : g.values.filter(v => seen[g.key].has(v))]));
};

export const emptyState = () => ({ q: '', sort: 'level', open: '', f: {} });

/** Parse a hash query string into state. `valid` = groupValues(); unknown keys/values ignored. */
export const parseQuery = (query, valid) => {
  const p = new URLSearchParams(query || '');
  const st = emptyState();
  FILTER_KEYS.forEach(k => {
    const raw = p.get(k);
    if (!raw) return;
    const ok = k === 'npc' ? ['known'] : valid[k] || [];
    const vals = raw.split(',').map(v => v.trim().toLowerCase()).filter(v => ok.includes(v));
    if (vals.length) st.f[k] = new Set(vals);
  });
  st.q = (p.get('q') || '').trim();
  const sort = p.get('sort');
  if (SORTS.includes(sort)) st.sort = sort;
  st.open = (p.get('open') || '').trim();
  return st;
};

export const hasFilters = st => !!st.q || st.sort !== 'level' || FILTER_KEYS.some(k => st.f[k]?.size);

/** Serialize state to a query string (stable order). */
export const serialize = (st, { withOpen = true } = {}) => {
  const parts = [];
  FILTER_KEYS.forEach(k => {
    const set = st.f[k];
    if (!set?.size) return;
    const order = k === 'npc' ? ['known'] : (GROUP[k].dynamic ? [...set].sort() : GROUP[k].values);
    parts.push(`${k}=${order.filter(v => set.has(v)).map(encodeURIComponent).join(',')}`);
  });
  if (st.q) parts.push(`q=${encodeURIComponent(st.q)}`);
  if (st.sort !== 'level') parts.push(`sort=${st.sort}`);
  if (withOpen && st.open) parts.push(`open=${encodeURIComponent(st.open)}`);
  return parts.join('&');
};

/** Does spell pass state's search + filters, ignoring group `skip`? ctx.knows(id) used for the npc group. */
export const matches = (s, st, skip, ctx = {}) => {
  if (st.q && !s.search.includes(st.q.toLowerCase())) return false;
  for (const k of FILTER_KEYS) {
    if (k === skip) continue;
    const set = st.f[k];
    if (!set?.size) continue;
    if (k === 'npc') { if (ctx.npcActive && !ctx.knows?.(s.id)) return false; continue; }
    if (!(s.tags[k] || []).some(v => set.has(v))) return false;
  }
  return true;
};

export const filterSpells = (spells, st, ctx) => spells.filter(s => matches(s, st, null, ctx));

/** Chip counts: for each group, how many spells each value yields given the other groups + search. */
export const chipCounts = (spells, st, valid, ctx = {}) => {
  const out = {};
  GROUPS.forEach(g => {
    const counts = Object.fromEntries((valid[g.key] || []).map(v => [v, 0]));
    spells.forEach(s => {
      if (!matches(s, st, g.key, ctx)) return;
      (s.tags[g.key] || []).forEach(v => { if (v in counts) counts[v]++; });
    });
    out[g.key] = counts;
  });
  if (ctx.npcActive) out.npc = { known: spells.filter(s => matches(s, st, 'npc', ctx) && ctx.knows?.(s.id)).length };
  return out;
};

export const sortSpells = (list, sort) => {
  const byName = (a, b) => a.name.localeCompare(b.name);
  const arr = [...list];
  if (sort === 'name') return arr.sort(byName);
  if (sort === 'school') return arr.sort((a, b) => a.school.localeCompare(b.school) || a.level - b.level || byName(a, b));
  return arr.sort((a, b) => a.level - b.level || byName(a, b));
};

// ---------- card rendering ----------

const SAVE_SHORT = s => `${s.slice(0, 3)} save`;
const damageText = d => d.map(x => `${x.dice ? `${x.dice} ` : ''}${x.type}`).join(', ');
const damagePills = d => {
  if (!d.length) return '';
  const withDice = d.filter(x => x.dice);
  const rest = d.filter(x => !x.dice);
  // Chromatic-orb style spells: "1d8 Acid / Cold / Fire…"
  if (withDice.length === 1 && rest.length) return pill(`${withDice[0].dice} ${[withDice[0], ...rest].map(x => x.type).join(' / ')}`, 'damage');
  return d.map(x => pill(`${x.dice ? `${x.dice} ` : ''}${x.type}`, 'damage')).join('');
};
const pill = (text, cls = '') => `<span class="spell-pill${cls ? ` ${cls}` : ''}">${escapeHtml(text)}</span>`;
const kv = (label, value, sub = '') => `<div class="spell-kv"><span>${label}</span><strong>${escapeHtml(value)}</strong>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</div>`;

const componentsTile = c => {
  const letters = [c.v && 'V', c.s && 'S', c.m && 'M'].filter(Boolean).join(', ');
  if (!letters) return '';
  let sub = '';
  if (c.m) {
    sub = c.m.text || '';
    if (c.m.costGp && !/gp/i.test(sub)) sub += ` (${c.m.costGp}+ GP)`;
    if (c.m.consumed && !/consume/i.test(sub)) sub += ' · consumed';
  }
  return kv('Components', letters, sub);
};

const renderTable = rows => {
  const cells = r => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim());
  const body = rows.filter(r => !/^\s*\|[\s|:-]+\|\s*$/.test(r));
  if (!body.length) return '';
  const [head, ...rest] = body;
  return `<div class="spell-table-wrap"><table class="spell-table"><thead><tr>${cells(head).map(c => `<th>${formatText(c)}</th>`).join('')}</tr></thead>`
    + `<tbody>${rest.map(r => `<tr>${cells(r).map(c => `<td>${formatText(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
};

const renderText = text => {
  const lines = String(text || '').split('\n');
  let html = '';
  let list = [];
  let table = [];
  const flush = () => {
    if (list.length) { html += `<ul>${list.map(l => `<li>${formatText(l)}</li>`).join('')}</ul>`; list = []; }
    if (table.length) { html += renderTable(table); table = []; }
  };
  lines.forEach(raw => {
    const l = raw.trim();
    if (!l) { flush(); return; }
    if (/^[-•]\s+/.test(l)) { if (table.length) flush(); list.push(l.replace(/^[-•]\s+/, '')); return; }
    if (l.startsWith('|')) { if (list.length) flush(); table.push(l); return; }
    flush();
    html += `<p>${formatText(l)}</p>`;
  });
  flush();
  return html;
};

const statBlockHtml = raw => {
  const sb = structureStatBlock(raw);
  const props = sb.props.map(p => `<p class="st-prop"><strong>${escapeHtml(p.label)}</strong> ${formatText(p.value)}</p>`).join('');
  const abil = sb.abilities ? `<table class="st-abil"><thead><tr><th></th>${sb.abilities.map(a => `<th>${a.ab}</th>`).join('')}</tr></thead><tbody>`
    + `<tr><th>Score</th>${sb.abilities.map(a => `<td>${escapeHtml(a.score)}</td>`).join('')}</tr>`
    + `<tr><th>Mod</th>${sb.abilities.map(a => `<td>${escapeHtml(a.mod)}</td>`).join('')}</tr>`
    + `<tr><th>Save</th>${sb.abilities.map(a => `<td>${escapeHtml(a.save)}</td>`).join('')}</tr></tbody></table>` : '';
  const sections = sb.sections.map(sec => (sec.title ? `<h5 class="st-sec">${escapeHtml(sec.title)}</h5>` : '')
    + sec.entries.map(e => `<p>${e.lead ? `<strong><em>${escapeHtml(e.lead)}.</em></strong> ` : ''}${formatText(e.text)}</p>`).join('')).join('');
  return `<section class="statblock">${sb.name ? `<h4 class="st-name">${escapeHtml(sb.name)}</h4>` : ''}`
    + (sb.type ? `<p class="st-type">${escapeHtml(sb.type)}</p>` : '')
    + (props || abil ? `<div class="st-core">${props}${abil}</div>` : '') + sections + '</section>';
};

const npcControls = s => {
  try { return npc.castControls?.(s) || ''; } catch (e) { console.error(e); return ''; }
};

const cardHtml = (s, ctx, open) => {
  const known = ctx.npcActive && ctx.knows?.(s.id);
  const stub = s.hasText === false && s.school === 'Unknown';  // name-only placeholder for a non-SRD spell
  const pills = stub ? pill('Needs text', 'missing') : [
    pill(s.cast.text, s.cast.unit === 'reaction' || s.cast.unit === 'bonus' ? 'cast' : ''),
    pill(s.range.text),
    s.area ? pill(s.area.text) : '',
    damagePills(s.damage),
    s.save ? pill(SAVE_SHORT(s.save)) : '',
    s.attack ? pill(`${title(s.attack)} attack`) : '',
    s.dur.conc ? pill('Concentration', 'conc') : ''
  ].join('');

  const tiles = stub ? '' : [
    kv('Casting time', s.cast.text + (s.ritual ? ' or Ritual' : ''), s.cast.cond || ''),
    kv('Range', s.range.text, s.area?.text || ''),
    kv('Duration', s.dur.text),
    componentsTile(s.comp),
    s.save ? kv('Save', s.save) : '',
    s.attack ? kv('Attack', `${title(s.attack)} spell attack`) : '',
    s.damage.length ? kv('Damage', damageText(s.damage)) : ''
  ].join('');

  const extra = (s.statBlocks || []).map(statBlockHtml).join('') + (s.upcast ? `<p class="spell-upcast"><strong>Using a Higher-Level Spell Slot:</strong> ${formatText(s.upcast)}</p>` : '')
    + (s.cantripUpgrade ? `<p class="spell-upcast"><strong>Cantrip Upgrade:</strong> ${formatText(s.cantripUpgrade)}</p>` : '');
  const controls = open ? npcControls(s) : '';

  return `<details class="spell${known ? ' is-known' : ''}" data-id="${escapeHtml(s.id)}"${open ? ' open' : ''}>`
    + `<summary><div class="spell-top"><div class="spell-head">`
    + `<span class="spell-name">${escapeHtml(s.name)}</span>`
    + (s.ritual ? '<span class="spell-ritual" title="Can be cast as a Ritual">Ritual</span>' : '')
    + (known ? `<span class="spell-known" title="Known by ${escapeHtml(ctx.npcName)}"><span class="sr-only">Known by ${escapeHtml(ctx.npcName)}</span></span>` : '')
    + `<span class="spell-source">${stub ? 'PHB 2024 · not entered yet' : `${escapeHtml(s.school)} · ${escapeHtml(s.classes.join(', '))}`}</span></div>`
    + `<span class="spell-level${s.level === 0 ? ' cantrip' : ''}">${levelLabel(s.level)}</span></div>`
    + `<div class="spell-meta">${pills}</div></summary>`
    + `<div class="spell-body">${tiles ? `<div class="spell-grid">${tiles}</div>` : ''}`
    + (s.hasText === false ? '<p class="spell-missing">Rules text not entered yet. <a href="#/import?name=' + encodeURIComponent(s.name) + '">Add it on the Import page</a>.</p>' : `<div class="spell-text">${renderText(s.text)}${extra}</div>`)
    + `<p class="spell-src">Source: ${escapeHtml(s.source)}</p>`
    + `<div class="spell-npc"${controls ? '' : ' hidden'}>${controls}</div>`
    + `</div></details>`;
};

// ---------- view ----------

let root;
let els = {};
let state = emptyState();
let valid = {};
let searchTimer;
let lastQuery = null; // last query string we wrote/applied, to ignore our own echoes
const mqDesktop = typeof matchMedia === 'function' ? matchMedia('(min-width: 900px)') : { matches: false, addEventListener() {} };

const ctx = () => {
  const a = npc.active?.() || null;
  return { npcActive: !!a, npcName: a?.name || 'NPC', knows: id => { try { return !!npc.knows?.(id); } catch { return false; } } };
};

const currentRoute = () => {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const view = path.split('/')[0] || 'spells';
  return { view, query };
};

const activeCount = () => FILTER_KEYS.reduce((n, k) => n + (st => st?.size || 0)(state.f[k]), 0);

const shell = () => `
  <div class="sb">
    <aside class="sb-filters" id="sbFilters" aria-label="Spell filters">
      <div class="sb-sheet-head">
        <h2 class="sb-sheet-title">Filters</h2>
        <button type="button" class="button ghost small" data-act="clear">Clear all</button>
        <button type="button" class="button primary sb-done" data-act="close-filters">Show <span data-count>0</span></button>
      </div>
      <div class="sb-groups"></div>
    </aside>
    <div class="sb-main">
      <section class="sb-toolbar card" aria-label="Search and sort">
        <div class="spell-toolbar">
          <label class="sr-only" for="sbSearch">Search spells</label>
          <input id="sbSearch" class="field sb-search" type="search" placeholder="Search spells, rules text…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
          <button type="button" class="button ghost sb-btn" data-act="clear-search">Clear</button>
        </div>
        <div class="sb-row">
          <button type="button" class="button sb-btn sb-filter-btn" data-act="open-filters" aria-controls="sbFilters" aria-expanded="false">Filters <span class="sb-badge" hidden>0</span></button>
          <span class="sb-npc-slot"></span>
          <label class="sr-only" for="sbSort">Sort by</label>
          <select id="sbSort" class="field sb-sort">
            <option value="level">Sort: Level</option><option value="name">Sort: Name</option><option value="school">Sort: School</option>
          </select>
        </div>
        <div class="sb-active" hidden></div>
      </section>
      <div class="sb-status">
        <p class="sb-count" aria-live="polite" aria-atomic="true"></p>
        <button type="button" class="button ghost small sb-share" data-act="share" title="Copy a link to this view">Share view</button>
        <button type="button" class="button ghost small sb-expand" data-act="expand">Expand all</button>
      </div>
      <div class="sb-list"></div>
      <div class="empty sb-empty" hidden>No spells match those filters.<br><button type="button" class="button small" data-act="clear">Clear all</button></div>
    </div>
  </div>`;

const chipHtml = (group, v, label) =>
  `<button type="button" class="chip sb-chip" data-group="${group}" data-value="${escapeHtml(v)}" aria-pressed="false">`
  + `<span class="sb-chip-label">${escapeHtml(label)}</span><span class="sb-chip-n" aria-hidden="true">0</span></button>`;

const groupHtml = g => `
  <details class="sb-group" data-group="${g.key}" open>
    <summary class="sb-group-head"><span>${g.label}</span><span class="sb-group-n" hidden></span></summary>
    <div class="sb-chips" role="group" aria-label="${g.label}">${valid[g.key].map(v => chipHtml(g.key, v, g.lbl(v))).join('')}</div>
  </details>`;

const buildGroups = () => {
  valid = groupValues(allSpells());
  const shown = GROUPS.filter(g => valid[g.key].length);
  const prim = shown.filter(g => g.primary).map(groupHtml).join('');
  const more = shown.filter(g => !g.primary).map(groupHtml).join('');
  els.groups.innerHTML = prim
    + `<button type="button" class="sb-more-toggle" data-act="more" aria-expanded="false" aria-controls="sbMore">More filters</button>`
    + `<div class="sb-more" id="sbMore" data-collapsed="true">${more}</div>`;
};

const renderNpcSlot = c => {
  els.npcSlot.innerHTML = c.npcActive
    ? `<button type="button" class="chip sb-chip sb-npc-chip" data-group="npc" data-value="known" aria-pressed="${state.f.npc?.has('known') ? 'true' : 'false'}">`
      + `<span class="sb-dot" aria-hidden="true"></span><span class="sb-chip-label">Known by ${escapeHtml(c.npcName)}</span><span class="sb-chip-n" aria-hidden="true">0</span></button>`
    : '';
};

const activeLabel = (k, v, c) => (k === 'npc' ? `Known by ${c.npcName}` : (GROUP[k].active || GROUP[k].lbl)(v));

const updateChrome = (c, total) => {
  const counts = chipCounts(allSpells(), state, valid, c);
  root.querySelectorAll('.sb-chip').forEach(btn => {
    const { group, value } = btn.dataset;
    const on = !!state.f[group]?.has(value);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const n = counts[group]?.[value] ?? 0;
    btn.querySelector('.sb-chip-n').textContent = n;
    btn.classList.toggle('is-zero', n === 0 && !on);
    btn.setAttribute('aria-label', `${btn.querySelector('.sb-chip-label').textContent}, ${n} spell${n === 1 ? '' : 's'}`);
  });
  root.querySelectorAll('.sb-group').forEach(d => {
    const n = state.f[d.dataset.group]?.size || 0;
    const badge = d.querySelector('.sb-group-n');
    badge.hidden = !n; badge.textContent = n;
    if (n) d.open = true;
  });
  // auto-open "More filters" when one of its groups is active
  const moreActive = GROUPS.some(g => !g.primary && state.f[g.key]?.size);
  if (moreActive) setMore(true);

  const n = activeCount();
  els.badge.hidden = !n; els.badge.textContent = n;
  els.filterBtn.setAttribute('aria-label', n ? `Filters, ${n} active` : 'Filters');

  const chips = [];
  FILTER_KEYS.forEach(k => (state.f[k] ? [...state.f[k]] : []).forEach(v => {
    if (k === 'npc' && !c.npcActive) return;
    chips.push(`<button type="button" class="sb-active-chip" data-group="${k}" data-value="${escapeHtml(v)}" aria-label="Remove filter ${escapeHtml(activeLabel(k, v, c))}">${escapeHtml(activeLabel(k, v, c))} <span aria-hidden="true">×</span></button>`);
  }));
  if (state.q) chips.unshift(`<button type="button" class="sb-active-chip" data-act="clear-search" aria-label="Remove search">“${escapeHtml(state.q)}” <span aria-hidden="true">×</span></button>`);
  els.active.hidden = !chips.length;
  els.active.innerHTML = chips.length ? `${chips.join('')}<button type="button" class="sb-clear-all" data-act="clear">Clear all</button>` : '';

  const label = `${total} spell${total === 1 ? '' : 's'}`;
  els.count.textContent = `${label} shown`;
  root.querySelectorAll('[data-count]').forEach(e => { e.textContent = label; });
  els.sort.value = state.sort;
  if (document.activeElement !== els.search) els.search.value = state.q;
};

const headingFor = (s, sort) => (sort === 'school' ? s.school : sort === 'level' ? levelLabel(s.level) : '');

const renderList = ({ keepScroll = false } = {}) => {
  const c = ctx();
  const openIds = new Set([...els.list.querySelectorAll('details.spell[open]')].map(d => d.dataset.id));
  if (state.open) openIds.add(state.open);
  const y = window.scrollY;
  const list = sortSpells(filterSpells(allSpells(), state, c), state.sort);

  let html = '';
  if (state.sort === 'name') {
    html = `<div class="sb-grid">${list.map(s => cardHtml(s, c, openIds.has(s.id))).join('')}</div>`;
  } else {
    const groups = [];
    list.forEach(s => {
      const h = headingFor(s, state.sort);
      if (!groups.length || groups[groups.length - 1].h !== h) groups.push({ h, items: [] });
      groups[groups.length - 1].items.push(s);
    });
    html = groups.map(g => `<section class="sb-section"><h2 class="sb-heading">${escapeHtml(g.h)} <span>· ${g.items.length}</span></h2>`
      + `<div class="sb-grid">${g.items.map(s => cardHtml(s, c, openIds.has(s.id))).join('')}</div></section>`).join('');
  }
  els.list.innerHTML = html;
  els.empty.hidden = list.length > 0;
  renderNpcSlot(c);
  updateChrome(c, list.length);
  updateExpandBtn();
  if (keepScroll) window.scrollTo(0, y);
};

const updateExpandBtn = () => {
  const cards = els.list.querySelectorAll('details.spell');
  const allOpen = cards.length > 0 && [...cards].every(d => d.open);
  els.expand.textContent = allOpen ? 'Collapse all' : 'Expand all';
  els.expand.disabled = !cards.length;
};

const toolbarOffset = () => (els.toolbar
  ? els.toolbar.getBoundingClientRect().height + (parseFloat(getComputedStyle(els.toolbar).top) || 0) : 0) + 8;

const scrollToResults = () => {
  const top = els.status.getBoundingClientRect().top + window.scrollY - toolbarOffset();
  if (window.scrollY > top) window.scrollTo(0, Math.max(0, top));
};

const scrollToOpen = () => {
  if (!state.open) return;
  const card = els.list.querySelector(`details.spell[data-id="${CSS.escape(state.open)}"]`);
  if (!card) return;
  if (!card.open) card.open = true;
  requestAnimationFrame(() => {
    const heading = state.sort === 'name' ? 0 : 44; // sticky section heading
    const top = card.getBoundingClientRect().top + window.scrollY - toolbarOffset() - heading;
    window.scrollTo(0, Math.max(0, top));
  });
};

const writeUrl = () => {
  const qs = serialize(state);
  lastQuery = qs;
  try { localStorage.setItem(LS_KEY, serialize(state, { withOpen: false })); } catch { /* private mode */ }
  if (currentRoute().view !== 'spells') return;
  const url = `${location.pathname}${location.search}#/spells${qs ? `?${qs}` : ''}`;
  if (url !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, '', url);
};

// state changed by the user: re-render + persist
const commit = ({ scroll = true } = {}) => {
  renderList();
  if (scroll) scrollToResults();
  writeUrl();
};

const toggleFilter = (group, value) => {
  const set = state.f[group] || (state.f[group] = new Set());
  if (set.has(value)) set.delete(value); else set.add(value);
  if (!set.size) delete state.f[group];
  commit();
};

const clearAll = ({ focus = false } = {}) => {
  state.f = {}; state.q = ''; state.open = '';
  els.search.value = '';
  commit();
  if (focus) els.search.focus();
};

const setMore = open => {
  const btn = els.groups.querySelector('.sb-more-toggle');
  const more = els.groups.querySelector('.sb-more');
  if (!btn || !more) return;
  more.dataset.collapsed = open ? 'false' : 'true';
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.textContent = open ? 'Fewer filters' : 'More filters';
};

const openSheet = () => {
  if (mqDesktop.matches) { els.filters.querySelector('.sb-chip')?.focus(); return; }
  els.filters.classList.add('is-open');
  els.filters.setAttribute('role', 'dialog');
  els.filters.setAttribute('aria-modal', 'true');
  els.filterBtn.setAttribute('aria-expanded', 'true');
  document.documentElement.classList.add('sb-sheet-open');
  els.filters.querySelector('.sb-done').focus();
};
const closeSheet = ({ focus = true } = {}) => {
  if (!els.filters.classList.contains('is-open')) return;
  els.filters.classList.remove('is-open');
  els.filters.removeAttribute('role');
  els.filters.removeAttribute('aria-modal');
  els.filterBtn.setAttribute('aria-expanded', 'false');
  document.documentElement.classList.remove('sb-sheet-open');
  if (focus) els.filterBtn.focus();
};

const share = async () => {
  writeUrl();
  const href = location.href;
  try {
    await navigator.clipboard.writeText(href);
    toast('Link copied');
  } catch {
    try {
      const ta = Object.assign(document.createElement('textarea'), { value: href });
      ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
      toast('Link copied');
    } catch { toast(href); }
  }
};

const onClick = e => {
  const chip = e.target.closest('.sb-chip, .sb-active-chip[data-group]');
  if (chip && root.contains(chip)) { toggleFilter(chip.dataset.group, chip.dataset.value); return; }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'clear') { closeSheet({ focus: false }); clearAll({ focus: true }); return; }
  if (act === 'clear-search') { if (!state.q && !activeCount()) { els.search.focus(); return; } clearAll({ focus: true }); return; }
  if (act === 'open-filters') { openSheet(); return; }
  if (act === 'close-filters') { closeSheet(); return; }
  if (act === 'more') { setMore(els.groups.querySelector('.sb-more').dataset.collapsed === 'true'); return; }
  if (act === 'share') { share(); return; }
  if (act === 'expand') {
    const cards = [...els.list.querySelectorAll('details.spell')];
    const open = !cards.every(d => d.open);
    cards.forEach(d => { d.open = open; });
    if (!open && state.open) { state.open = ''; writeUrl(); }
    updateExpandBtn();
    return;
  }
  // user toggling a card: track it as open=<id> for sharing
  const sum = e.target.closest('details.spell > summary');
  if (sum) {
    const card = sum.parentElement;
    setTimeout(() => {
      if (card.open) state.open = card.dataset.id;
      else if (state.open === card.dataset.id) state.open = '';
      writeUrl();
      updateExpandBtn();
    }, 0);
  }
};

// lazily fill NPC cast controls when a card opens
const onToggle = e => {
  const card = e.target;
  if (!(card instanceof HTMLDetailsElement) || !card.classList.contains('spell') || !card.open) return;
  fillControls(card);
};
const fillControls = card => {
  const box = card.querySelector('.spell-npc');
  const s = allSpells().find(x => x.id === card.dataset.id);
  if (!box || !s) return;
  const html = npcControls(s);
  box.innerHTML = html;
  box.hidden = !html;
};

const applyQuery = query => {
  const next = parseQuery(query, valid);
  const qs = serialize(next);
  if (qs === serialize(state) && qs === lastQuery) return false;
  state = next;
  lastQuery = qs;
  els.search.value = state.q;
  return true;
};

const onRoute = r => {
  if (!root || (r?.view ?? currentRoute().view) !== 'spells') return;
  const query = r?.query ?? currentRoute().query;
  if (!query) {
    // navigating to plain #/spells (nav link): keep current state, reflect it in the URL
    if (hasFilters(state) || state.open) writeUrl();
    return;
  }
  if (query === lastQuery) return;
  if (applyQuery(query)) { renderList(); scrollToOpen(); }
  try { localStorage.setItem(LS_KEY, serialize(state, { withOpen: false })); } catch { /* ignore */ }
};

export function init(rootEl) {
  root = rootEl;
  root.classList.add('sb-root');
  root.innerHTML = shell();
  els = {
    filters: root.querySelector('.sb-filters'), groups: root.querySelector('.sb-groups'),
    toolbar: root.querySelector('.sb-toolbar'), search: root.querySelector('#sbSearch'), sort: root.querySelector('#sbSort'),
    filterBtn: root.querySelector('.sb-filter-btn'), badge: root.querySelector('.sb-badge'), npcSlot: root.querySelector('.sb-npc-slot'),
    active: root.querySelector('.sb-active'), status: root.querySelector('.sb-status'), count: root.querySelector('.sb-count'),
    expand: root.querySelector('.sb-expand'), list: root.querySelector('.sb-list'), empty: root.querySelector('.sb-empty')
  };
  buildGroups();

  // initial state: hash, else last saved state
  const r = currentRoute();
  let initial = r.view === 'spells' ? parseQuery(r.query, valid) : emptyState();
  if (!hasFilters(initial)) {
    let saved = '';
    try { saved = localStorage.getItem(LS_KEY) || ''; } catch { /* ignore */ }
    const restored = parseQuery(saved, valid);
    restored.open = initial.open;
    initial = restored;
  }
  state = initial;
  els.search.value = state.q;
  renderList();
  writeUrl();
  scrollToOpen();

  root.addEventListener('click', onClick);
  root.addEventListener('toggle', onToggle, true);
  els.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const q = els.search.value.trim();
      if (q === state.q) return;
      state.q = q;
      commit();
    }, 100);
  });
  els.search.addEventListener('keydown', e => {
    if (e.key === 'Escape' && els.search.value) { e.preventDefault(); clearAll({ focus: true }); }
    if (e.key === 'Enter') els.search.blur();
  });
  els.sort.addEventListener('change', () => { state.sort = SORTS.includes(els.sort.value) ? els.sort.value : 'level'; commit(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && els.filters.classList.contains('is-open')) closeSheet(); });
  mqDesktop.addEventListener?.('change', () => closeSheet({ focus: false }));

  // keep sticky headings under the toolbar
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => root.style.setProperty('--sb-toolbar-h', `${els.toolbar.offsetHeight}px`)).observe(els.toolbar);
  }

  // mark the toolbar as stuck (CSS paints a backdrop strip above it only then, never over #npcBar)
  let stuckRaf = 0;
  const checkStuck = () => {
    stuckRaf = 0;
    const top = parseFloat(getComputedStyle(els.toolbar).top) || 0;
    els.toolbar.classList.toggle('is-stuck', !root.hidden && els.toolbar.getBoundingClientRect().top <= top + 0.5 && window.scrollY > 0);
  };
  window.addEventListener('scroll', () => { if (!stuckRaf) stuckRaf = requestAnimationFrame(checkStuck); }, { passive: true });

  bus.on('data:ready', () => {
    buildGroups();
    // drop values that no longer exist
    state = { ...parseQuery(serialize(state), valid) };
    renderList({ keepScroll: true });
  });
  bus.on('npc:active', () => renderList({ keepScroll: true }));
  bus.on('npc:change', () => {
    // known-state may have changed: cheap full re-render keeps open cards; also refresh controls
    renderList({ keepScroll: true });
  });
  bus.on('route', onRoute);
  window.addEventListener('hashchange', () => onRoute(currentRoute()));
}
