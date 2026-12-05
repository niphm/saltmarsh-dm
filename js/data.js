// Loads SRD spells + private spells from the store, derives filter tags. See docs/ARCHITECTURE.md.
import { bus } from './bus.js';
import { store } from './store.js';
import { slugify } from './spellparse.js';

let srd = [];
let placeholders = [];   // non-SRD 2024 spells known by name only (data/non-srd-2024.json)
let spells = [];
let byId = new Map();

const rangeBucket = r => {
  if (r.kind === 'self') return 'self';
  if (r.kind === 'touch') return 'touch';
  if (r.kind === 'feet') return r.feet <= 30 ? 'short' : r.feet <= 120 ? 'medium' : 'long';
  return 'long';
};
const durBucket = d => {
  if (d.minutes === 0) return 'instant';
  if (/until dispelled/i.test(d.text)) return 'dispelled';
  if (d.minutes == null) return 'special';
  if (d.minutes <= 1) return 'minute';
  if (d.minutes < 60) return 'under-hour';
  return 'hour-plus';
};

// Tag groups: each spell gets { group: [values] }. Values are stable slugs used in the URL hash.
export const deriveTags = s => ({
  level: [s.level === 0 ? 'cantrip' : String(s.level)],
  school: [s.school.toLowerCase()],
  class: s.classes.map(c => c.toLowerCase()),
  cast: [s.cast.unit],
  conc: s.dur.conc ? ['yes'] : ['no'],
  ritual: s.ritual ? ['yes'] : ['no'],
  dmg: s.damage.map(d => d.type.toLowerCase()),
  save: s.save ? [s.save.slice(0, 3).toLowerCase()] : [],
  atk: s.attack ? [s.attack] : [],
  comp: [s.comp.v && 'v', s.comp.s && 's', s.comp.m && 'm', s.comp.m?.costGp && 'costly', s.comp.m?.consumed && 'consumed'].filter(Boolean),
  range: [rangeBucket(s.range)],
  dur: [durBucket(s.dur)],
  src: [s.source === 'SRD 5.2.1' ? 'srd' : s.source === 'Homebrew' ? 'homebrew' : 'phb', s.hasText === false && 'missing'].filter(Boolean)
});

const searchText = s => [s.name, s.school, s.classes.join(' '), s.cast.text, s.cast.cond, s.range.text, s.area?.text,
  s.comp.m?.text, s.dur.text, s.attack && `${s.attack} spell attack`, s.save && `${s.save} save`,
  s.damage.map(d => `${d.dice || ''} ${d.type}`).join(' '), s.upcast, s.cantripUpgrade, s.text, (s.statBlocks || []).map(b => [b.name, ...(b.lines || [])].join(' ')).join(' '), s.source,
  s.ritual && 'ritual', s.dur.conc && 'concentration'].filter(Boolean).join(' ').toLowerCase();

const rebuild = () => {
  const priv = store.get('privateSpells') || [];
  const map = new Map(srd.map(s => [s.id, s]));
  placeholders.forEach(s => { if (!map.has(s.id)) map.set(s.id, s); });
  priv.forEach(s => map.set(s.id, { hasText: true, ...s }));
  spells = [...map.values()].map(s => ({ ...s, tags: deriveTags(s), search: searchText(s) }))
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  byId = new Map(spells.map(s => [s.id, s]));
  bus.emit('data:ready', { count: spells.length });
};

export const loadSpells = async () => {
  const res = await fetch('data/spells.json', { cache: 'no-cache' });
  srd = (await res.json()).spells;
  try {
    const list = (await (await fetch('data/non-srd-2024.json', { cache: 'no-cache' })).json()).spells || [];
    placeholders = list.map(([name, level]) => ({
      id: slugify(name), name, level, school: 'Unknown', classes: [],
      cast: { unit: 'unknown', text: '' }, ritual: false, range: { text: '', kind: 'unknown', feet: null }, area: null,
      comp: { v: false, s: false, m: null }, dur: { text: '', conc: false, minutes: null, rounds: null },
      attack: null, save: null, damage: [], upcast: null, cantripUpgrade: null, text: '', source: 'PHB 2024', hasText: false
    }));
  } catch (e) { console.warn('[data] non-SRD name list unavailable', e); }
  rebuild();
  bus.on('store:change', ({ key }) => { if (key === 'privateSpells') rebuild(); });
  return spells;
};
export const allSpells = () => spells;
export const missingSpells = () => spells.filter(s => s.hasText === false);
export const getSpell = id => byId.get(id);
export const levelLabel = l => (l === 0 ? 'Cantrip' : `Level ${l}`);
export const ordinal = n => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
