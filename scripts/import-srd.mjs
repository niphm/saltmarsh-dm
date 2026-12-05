#!/usr/bin/env node
// Builds data/spells.json from the Open5e fixture of the SRD 5.2.1 (2024 rules) spells.
// Source: https://github.com/open5e/open5e-api (data/v2/wizards-of-the-coast/srd-2024/Spell.json)
// Usage: node scripts/import-srd.mjs [path-or-url-to-Spell.json]
import { readFile, writeFile } from 'node:fs/promises';

const DEFAULT_URL = 'https://raw.githubusercontent.com/open5e/open5e-api/staging/data/v2/wizards-of-the-coast/srd-2024/Spell.json';
const src = process.argv[2] || DEFAULT_URL;

const load = async s => s.startsWith('http') ? (await fetch(s)).json() : JSON.parse(await readFile(s, 'utf8'));
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const title = s => s.replace(/\b\w/g, c => c.toUpperCase());

const CAST = {
  'action': { unit: 'action', text: 'Action' },
  'bonus-action': { unit: 'bonus', text: 'Bonus Action' },
  'reaction': { unit: 'reaction', text: 'Reaction' },
  '1minute': { unit: 'longer', text: '1 Minute' },
  '10minutes': { unit: 'longer', text: '10 Minutes' },
  '1hour': { unit: 'longer', text: '1 Hour' },
  '8hours': { unit: 'longer', text: '8 Hours' },
  '12hours': { unit: 'longer', text: '12 Hours' },
  '24hours': { unit: 'longer', text: '24 Hours' }
};

export const durationInfo = (raw, conc) => {
  const d = (raw || '').toLowerCase().trim();
  let minutes = null, rounds = null;
  const m = d.match(/^(\d+)\s+(round|minute|hour|day)s?$/);
  if (m) {
    const n = Number(m[1]);
    minutes = { round: n / 10, minute: n, hour: n * 60, day: n * 1440 }[m[2]];
    if (m[2] === 'round') rounds = n;
    else if (m[2] === 'minute' && n <= 10) rounds = n * 10;
  } else if (d === 'instantaneous') minutes = 0;
  const base = d === 'instantaneous' ? 'Instantaneous' : cap(raw.trim());
  return { text: conc ? `Concentration, up to ${raw.trim()}` : base, conc: !!conc, minutes, rounds };
};

const rangeInfo = f => {
  const t = (f.range_text || '').trim();
  const lower = t.toLowerCase();
  let kind = 'feet';
  if (lower.startsWith('self')) kind = 'self';
  else if (lower === 'touch') kind = 'touch';
  else if (lower === 'sight') kind = 'sight';
  else if (lower === 'unlimited') kind = 'unlimited';
  else if (/mile/.test(lower)) kind = 'miles';
  else if (lower === 'special') kind = 'special';
  const feet = kind === 'feet' ? Number(f.range) || Number((t.match(/\d+/) || [])[0]) || null
    : kind === 'miles' ? (Number((t.match(/\d+/) || [])[0]) || 1) * 5280 : null;
  return { text: cap(t), kind, feet };
};

const materialInfo = f => {
  if (!f.material) return null;
  const text = (f.material_specified || '').trim();
  const g = text.match(/([\d,]+)\+?\s*GP/i);
  const costGp = g ? Number(g[1].replace(/,/g, '')) : null;
  const consumed = !!f.material_consumed || /consumes/i.test(text);
  return { text, costGp, consumed };
};

const attackKind = f => {
  if (!f.attack_roll) return null;
  if (/melee spell attack/i.test(f.desc)) return 'melee';
  if (/ranged spell attack/i.test(f.desc)) return 'ranged';
  return 'ranged';
};

export const mapSpell = (pk, f) => {
  const id = pk.replace(/^srd-2024_/, '');
  const conc = !!f.concentration;
  const cast = CAST[f.casting_time] || { unit: 'longer', text: title(f.casting_time.replace(/(\d+)/, '$1 ')) };
  const spell = {
    id,
    name: f.name,
    level: f.level,
    school: cap(f.school),
    classes: (f.classes || []).map(c => cap(c.replace(/^srd-2024_/, ''))).sort(),
    cast: { ...cast, ...(f.reaction_condition ? { cond: f.reaction_condition } : {}) },
    ritual: !!f.ritual,
    range: rangeInfo(f),
    area: f.shape_type ? { shape: f.shape_type, size: f.shape_size, text: `${f.shape_size ? f.shape_size + '-ft ' : ''}${cap(f.shape_type)}` } : null,
    comp: { v: !!f.verbal, s: !!f.somatic, m: materialInfo(f) },
    dur: durationInfo(f.duration, conc),
    attack: attackKind(f),
    save: f.saving_throw_ability ? cap(f.saving_throw_ability) : null,
    damage: (f.damage_types || []).map((type, i) => ({ dice: i === 0 && f.damage_roll ? f.damage_roll : null, type: cap(type) })),
    upcast: f.level > 0 && f.higher_level ? f.higher_level : null,
    cantripUpgrade: f.level === 0 && f.higher_level ? f.higher_level : null,
    text: (f.desc || '').trim(),
    source: 'SRD 5.2.1',
    hasText: true
  };
  return spell;
};

const main = async () => {
  const rows = await load(src);
  const spells = rows.filter(r => r.fields.document === 'srd-2024').map(r => mapSpell(r.pk, r.fields))
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  const out = { generated: new Date().toISOString().slice(0, 10), source: 'SRD 5.2.1 via Open5e', count: spells.length, spells };
  await writeFile(new URL('../data/spells.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
  console.log(`Wrote ${spells.length} spells to data/spells.json`);
};

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
