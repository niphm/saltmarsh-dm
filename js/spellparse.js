// Parser for spell blocks pasted from the 2024 Player's Handbook (PDF/print layout) or D&D Beyond.
// Pure module (no DOM): used by js/account.js and tested with `node --test tests/`.
//
//   parseSpellBlocks(text) -> [{ spell, warnings: [string] }]
//   spellToText(spell)     -> text block in the same layout (used to load a saved spell back for editing)
//   slugify(name)          -> id used by data/spells.json ("Hunter's Mark" -> "hunters-mark")
//
// Spell object shape: see docs/ARCHITECTURE.md.

export const SCHOOLS = ['Abjuration', 'Conjuration', 'Divination', 'Enchantment', 'Evocation', 'Illusion', 'Necromancy', 'Transmutation'];
export const ABILITIES = ['Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma'];
export const DAMAGE_TYPES = ['Acid', 'Bludgeoning', 'Cold', 'Fire', 'Force', 'Lightning', 'Necrotic', 'Piercing', 'Poison', 'Psychic', 'Radiant', 'Slashing', 'Thunder'];
const SHAPES = ['Cone', 'Cube', 'Cylinder', 'Emanation', 'Line', 'Sphere'];

const SCHOOL_RE = SCHOOLS.join('|');
// "Level 3 Evocation (Sorcerer, Wizard)" | "Evocation Cantrip (Sorcerer, Wizard)" | 2014 style "3rd-level evocation (ritual)"
const HEADER_RES = [
  { re: new RegExp(`^level\\s+(\\d)\\s+(${SCHOOL_RE})\\b\\s*(.*)$`, 'i'), level: m => Number(m[1]), school: m => m[2], rest: m => m[3] },
  { re: new RegExp(`^(${SCHOOL_RE})\\s+cantrip\\b\\s*(.*)$`, 'i'), level: () => 0, school: m => m[1], rest: m => m[2] },
  { re: new RegExp(`^(\\d)(?:st|nd|rd|th)[- ]level\\s+(${SCHOOL_RE})\\b\\s*(.*)$`, 'i'), level: m => Number(m[1]), school: m => m[2], rest: m => m[3] },
  { re: new RegExp(`^(${SCHOOL_RE})\\s+level\\s+(\\d)\\b\\s*(.*)$`, 'i'), level: m => Number(m[2]), school: m => m[1], rest: m => m[3] }
];

const FIELDS = [
  { key: 'cast', re: /^casting\s+time\b\s*:?\s*/i },
  { key: 'range', re: /^range(?:\s*\/\s*area)?\b\s*:?\s*/i },
  { key: 'comp', re: /^components?\b\s*:?\s*/i },
  { key: 'dur', re: /^duration\b\s*:?\s*/i }
];

const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
const titleCase = s => s.toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_, a, b) => a + b.toUpperCase())
  .replace(/\b(Of|The|And|To|From|In|On|With|Or|A|An)\b/g, (w, _1, i) => (i === 0 ? w : w.toLowerCase()));
const num = s => Number(String(s).replace(/,/g, ''));

const chars = (...codes) => String.fromCharCode(...codes);
const RSQ = chars(0x2018, 0x2019); // curly apostrophes
const SPACES_RE = new RegExp(`[${chars(0xa0, 0x2007, 0x202f)}]`, 'g');
const HYPHENS_RE = new RegExp(`[${chars(0x2010, 0x2011, 0x2012)}]`, 'g'); // typographic/non-breaking hyphens from PDFs
const QUOTES_RE = new RegExp(`[${RSQ}]`, 'g');
const DQUOTES_RE = new RegExp(`[${chars(0x201c, 0x201d)}]`, 'g');
const SOFT_HYPHEN_RE = new RegExp(chars(0xad), 'g');
const DIACRITICS_RE = new RegExp(`[${chars(0x300)}-${chars(0x36f)}]`, 'g');

export const slugify = name => String(name || '').toLowerCase().normalize('NFKD').replace(DIACRITICS_RE, '')
  .replace(QUOTES_RE, '').replace(/['/]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const normalise = text => String(text || '')
  .replace(/\r\n?/g, '\n')
  .replace(SPACES_RE, ' ')
  .replace(HYPHENS_RE, '-')
  .replace(QUOTES_RE, "'")
  .replace(DQUOTES_RE, '"')
  .replace(SOFT_HYPHEN_RE, '')
  .replace(/[ \t]+/g, ' ')
  .split('\n').map(l => l.trim());

const matchHeader = line => {
  for (const h of HEADER_RES) {
    const m = line.match(h.re);
    if (m) return { level: h.level(m), school: titleCase(h.school(m)), rest: h.rest(m).trim() };
  }
  return null;
};

const fieldOf = line => {
  for (const f of FIELDS) {
    const m = line.match(f.re);
    if (m) return { key: f.key, value: line.slice(m[0].length).trim() };
  }
  return null;
};

const parenBalance = s => (s.match(/\(/g) || []).length - (s.match(/\)/g) || []).length;

// ---------- field parsers ----------

export const parseCast = raw => {
  let text = raw.trim().replace(/\.$/, '');
  let ritual = false;
  const r = text.match(/\s*(?:,|\bor\b)\s*ritual\s*$/i);
  if (r) { ritual = true; text = text.slice(0, r.index).trim(); }
  if (/^ritual$/i.test(text)) { ritual = true; text = ''; }
  let cond;
  const comma = text.indexOf(',');
  if (comma > 0) { cond = text.slice(comma + 1).trim(); text = text.slice(0, comma).trim(); }
  text = text.replace(/^(1|one)\s+(action|bonus action|reaction)$/i, '$2'); // 2014 style "1 action"
  const lower = text.toLowerCase();
  const unit = /^action$/.test(lower) ? 'action' : /^bonus action$/.test(lower) ? 'bonus'
    : /^reaction$/.test(lower) ? 'reaction' : 'longer';
  const cast = { unit, text: titleCase(text || 'Action') };
  if (cond) cast.cond = cond;
  return { cast, ritual };
};

const SHAPE_RE = new RegExp(`(\\d+)-(?:foot|feet|ft\\.?)(?:[- ](radius|diameter|wide|long|tall|high))?\\s+(${SHAPES.join('|')})\\b`, 'i');
const areaFrom = s => {
  const m = String(s || '').match(SHAPE_RE);
  if (!m) return null;
  const shape = m[3].toLowerCase();
  return { shape, size: Number(m[1]), text: `${m[1]}-ft ${cap(shape)}` };
};

export const parseRange = raw => {
  const full = raw.trim().replace(/\.$/, '');
  const paren = full.match(/\(([^)]*)\)/);
  const base = full.replace(/\s*\([^)]*\)\s*/, ' ').trim();
  const lower = base.toLowerCase();
  let kind = 'special', feet = null;
  let m;
  if (/^self\b/.test(lower)) kind = 'self';
  else if (/^touch\b/.test(lower)) kind = 'touch';
  else if (/^sight\b/.test(lower)) kind = 'sight';
  else if (/^unlimited\b/.test(lower)) kind = 'unlimited';
  else if ((m = lower.match(/^([\d,]+)\s*(?:miles?|mi\.?)$/))) { kind = 'miles'; feet = num(m[1]) * 5280; }
  else if ((m = lower.match(/^([\d,]+)\s*(?:feet|foot|ft\.?)$/))) { kind = 'feet'; feet = num(m[1]); }
  const text = kind === 'feet' ? `${num(m[1])} feet` : kind === 'miles' ? `${num(m[1])} mile${num(m[1]) === 1 ? '' : 's'}` : cap(base);
  return { range: { text, kind, feet }, area: paren ? areaFrom(paren[1]) : null, known: kind !== 'special' || /^special$/i.test(base) };
};

export const parseComponents = raw => {
  const s = raw.trim();
  const open = s.indexOf('(');
  const head = open >= 0 ? s.slice(0, open) : s;
  let mText = null;
  if (open >= 0) {
    let depth = 0, end = s.length;
    for (let i = open; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')' && --depth === 0) { end = i; break; }
    }
    mText = s.slice(open + 1, end).trim();
  }
  const v = /\bV\b/i.test(head), sm = /\bS\b/i.test(head), m = /\bM\b/i.test(head) || mText != null;
  let mat = null;
  if (m) {
    const text = (mText || '').replace(/\s+/g, ' ');
    const g = text.match(/([\d,]+)\+?\s*GP\b/i);
    mat = { text, costGp: g ? num(g[1]) : null, consumed: /\bconsum/i.test(text) };
  }
  return { comp: { v, s: sm, m: mat }, known: v || sm || m };
};

export const parseDuration = raw => {
  let text = raw.trim().replace(/\.$/, '');
  const conc = /^concentration\b/i.test(text);
  let rest = text.replace(/^concentration\s*,?\s*/i, '').replace(/^up\s+to\s+/i, '').trim();
  if (conc) text = `Concentration, up to ${rest.toLowerCase()}`;
  else text = cap(text.toLowerCase().replace(/^instantaneous$/, 'Instantaneous'));
  let minutes = null, rounds = null, known = true;
  const lower = rest.toLowerCase();
  const m = lower.match(/^(\d+)\s+(round|minute|hour|day)s?$/);
  if (m) {
    const n = Number(m[1]);
    minutes = { round: n / 10, minute: n, hour: n * 60, day: n * 1440 }[m[2]];
    if (m[2] === 'round') rounds = n;
    else if (minutes <= 10) rounds = minutes * 10;
  } else if (lower === 'instantaneous') minutes = 0;
  else if (!/^(until dispelled|special|permanent)/.test(lower)) known = false;
  return { dur: { text, conc, minutes, rounds }, known };
};

const LEADIN_RE = /^(?:\*\*_?)?([A-Z][\w'-]*(?:\s+(?:[A-Z][\w'-]*|of|the|and|to|a|an|in|on|or|with|for|from))*)\.(?:_?\*\*)?\s+(?=\S)/;
const UPCAST_RE = /^(?:\*\*_?)?(?:using\s+a\s+higher[- ]level\s+spell\s+slot|at\s+higher\s+levels)\.?(?:_?\*\*)?\s*/i;
const CANTRIP_RE = /^(?:\*\*_?)?cantrip\s+upgrade\.?(?:_?\*\*)?\s*/i;

// Join hard-wrapped PDF lines into paragraphs; D&D Beyond copies already have one paragraph per line.
const toParagraphs = lines => {
  const paras = [];
  let cur = null;
  for (const line of lines) {
    if (!line) { if (cur != null) { paras.push(cur); cur = null; } continue; }
    if (cur == null) { cur = line; continue; }
    const prevEndsSentence = /[.!?:")]$/.test(cur);
    const startsLower = /^[a-z(0-9]/.test(line);
    const isLeadIn = UPCAST_RE.test(line) || CANTRIP_RE.test(line);
    if (!isLeadIn && (!prevEndsSentence || startsLower)) {
      cur = /[a-z]-$/.test(cur) && /^[a-z]/.test(line) ? cur + line : `${cur} ${line}`;
    } else { paras.push(cur); cur = line; }
  }
  if (cur != null) paras.push(cur);
  return paras;
};

const findAttack = text => (/\bmelee spell attack/i.test(text) ? 'melee' : /\branged spell attack/i.test(text) ? 'ranged' : null);

const SAVE_RE = new RegExp(`\\b(?:make|makes|making|succeed on|succeeds on|attempt|attempts|fail|fails|failed)\\s+(?:a|an|another)\\s+(?:DC\\s*\\d+\\s+)?(${ABILITIES.join('|')})\\s+saving\\s+throw`, 'i');
const findSave = text => { const m = text.match(SAVE_RE); return m ? cap(m[1].toLowerCase()) : null; };

const TYPE_RE = DAMAGE_TYPES.join('|');
const DMG_RE = new RegExp(`(\\d+d\\d+(?:\\s*[+-]\\s*\\d+)?)\\s+(${TYPE_RE})\\s+damage`, 'gi');
const CHOSEN_RE = /(\d+d\d+(?:\s*[+-]\s*\d+)?)\s+damage\s+of\s+(?:a|the)\s+(?:type\s+you\s+choose|chosen\s+type)/i;
const TYPE_LIST_RE = new RegExp(`\\b((?:${TYPE_RE})(?:,\\s*(?:or\\s+)?(?:${TYPE_RE}))+)`, 'g');
const BARE_RE = new RegExp(`\\b(${TYPE_RE})\\s+damage\\b`, 'g');
const findDamage = text => {
  const out = [];
  const add = (dice, t) => { const type = cap(t.toLowerCase()); if (!out.some(d => d.type === type)) out.push({ dice, type }); };
  for (const m of text.matchAll(DMG_RE)) add(m[1].replace(/\s+/g, ' '), m[2]);
  // "takes 3d8 damage of the chosen type" + "Choose Acid, Cold, Fire, ... or Thunder"
  const chosen = text.match(CHOSEN_RE);
  if (chosen) {
    const list = [...text.matchAll(TYPE_LIST_RE)].map(m => m[1]).sort((a, b) => b.length - a.length)[0];
    if (list) list.split(/,\s*(?:or\s+)?/).forEach((t, i) => add(i === 0 ? chosen[1] : null, t));
  }
  // "it can be Force damage or ..." (no dice), but not "Resistance to Fire damage"
  for (const m of text.matchAll(BARE_RE)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (!/(resistance|immunity|immune|vulnerability|vulnerable|resistant)\b[^.]*$/i.test(before)) add(null, m[1]);
  }
  return out;
};

const markLeadIn = p => (p.startsWith('**') ? p : p.replace(LEADIN_RE, (all, name) => (name.split(/\s+/).length <= 6 ? `**_${name}._** ` : all)));

// ---------- creature stat blocks (summoning spells) ----------
// A stat block starts with a short creature-name line followed by a size/type line ("Small Beast, Neutral")
// or an Armor Class line. Everything from there to the end of the spell belongs to the stat block, except a
// "Using a Higher-Level Spell Slot." paragraph, which goes back to the spell.

const SIZE_RE = /^(?:\*\*_?|_)?(?:Tiny|Small|Medium|Large|Huge|Gargantuan)\b/;
const AC_RE = /^(?:\*\*_?)?(?:Armor Class|AC)\b\s*:?\s*\d/i;
const STAT_SECTIONS = ['Traits', 'Actions', 'Bonus Actions', 'Reactions', 'Legendary Actions'];
const SECTION_RE = new RegExp(`^(?:\\*\\*_?|#+\\s*)?(${STAT_SECTIONS.join('|')})(?:_?\\*\\*)?:?$`, 'i');
const PROP_LABELS = ['Armor Class', 'AC', 'Hit Points', 'HP', 'Speed', 'Initiative', 'Saving Throws', 'Skills',
  'Damage Resistances', 'Damage Immunities', 'Damage Vulnerabilities', 'Resistances', 'Immunities', 'Vulnerabilities',
  'Condition Immunities', 'Senses', 'Languages', 'Challenge Rating', 'Challenge', 'CR', 'Proficiency Bonus', 'Gear'];
const PROP_RE = new RegExp(`^(?:\\*\\*_?)?(${PROP_LABELS.join('|')})(?:_?\\*\\*)?(?:\\s*:\\s*|\\s+)(.+)$`);
const ABIL = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
const SIGN = '[+\\u2212\\u2013-]';
const ABIL_SCORE_RE = new RegExp(`(\\d+)\\s*\\((${SIGN}?\\d+)(?:\\s*\\/\\s*(${SIGN}?\\d+))?\\)`, 'g');
const ABIL_ROW_RE = new RegExp(`\\b(STR|DEX|CON|INT|WIS|CHA)\\b\\s+(\\d+)\\s+(${SIGN}\\d+)(?:\\s+(${SIGN}\\d+))?`, 'gi');
const ABIL_JUNK_RE = new RegExp(`\\b(?:STR|DEX|CON|INT|WIS|CHA|Mod|Save|Score)\\b|\\d+\\s*\\(${SIGN}?\\d+(?:\\s*\\/\\s*${SIGN}?\\d+)?\\)|${SIGN}?\\d+|[|\\t\\s/()*_]`, 'gi');
const isAbilityLine = l => /\b(STR|DEX|CON|INT|WIS|CHA)\b|\d+\s*\(/i.test(l) && !l.replace(ABIL_JUNK_RE, '');
const isNameLike = l => l && l.length <= 60 && !/[.:;,!?]$/.test(l) && !SECTION_RE.test(l) && !PROP_RE.test(l) && /^[*_#\s]*[A-Z]/.test(l);
const nextNonBlank = (lines, k) => { let j = k + 1; while (j < lines.length && !lines[j]) j++; return j < lines.length ? j : -1; };

// Index in `lines` where each stat block starts (its name line, or the AC line if there is no name).
const statStarts = lines => {
  const out = [];
  let inBlock = false;
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    if (!l) continue;
    const j = nextNonBlank(lines, k);
    if (isNameLike(l) && !SIZE_RE.test(l) && j > 0 && (SIZE_RE.test(lines[j]) || AC_RE.test(lines[j]))) { out.push(k); inBlock = true; k = j; continue; }
    if (!inBlock && AC_RE.test(l)) { out.push(k); inBlock = true; }
  }
  return out;
};

const cleanStatLine = l => l.replace(/^#+\s*/, '').trim();

// Split body lines into spell lines, stat blocks [{ name, lines }], and any upcast/cantrip text found inside.
const splitStatBlocks = lines => {
  const starts = statStarts(lines);
  if (!starts.length) return { spellLines: lines, blocks: [], extra: [] };
  const extra = [];
  const blocks = starts.map((st, n) => {
    const seg = lines.slice(st, n + 1 < starts.length ? starts[n + 1] : lines.length);
    const hasName = !AC_RE.test(seg[0]);
    const name = hasName ? cleanStatLine(seg[0]).replace(/[*_]/g, '') : '';
    const out = [];
    for (let k = hasName ? 1 : 0; k < seg.length; k++) {
      const l = seg[k];
      if (!l) continue;
      if (UPCAST_RE.test(l) || CANTRIP_RE.test(l)) {
        let p = l;
        while (k + 1 < seg.length && seg[k + 1] && (!/[.!?:")]$/.test(p) || /^[a-z(0-9]/.test(seg[k + 1]))) p += ` ${seg[++k]}`;
        extra.push(p);
        continue;
      }
      out.push(cleanStatLine(l));
    }
    return { name, lines: out };
  });
  return { spellLines: lines.slice(0, starts[0]), blocks, extra };
};

// Turn a stored stat block into display parts:
// { name, type, props: [{label, value}], abilities: [{ab, score, mod, save}] | null, sections: [{title, entries: [{lead, text}]}] }
export const structureStatBlock = sb => {
  const res = { name: sb.name || '', type: '', props: [], abilities: null, sections: [] };
  let section = { title: '', entries: [] };
  res.sections.push(section);
  const abilLines = [];
  let last = null;  // what a wrapped continuation line appends to
  const ends = t => /[.!?:")]$/.test(t);
  for (const raw of sb.lines || []) {
    const l = raw.trim();
    if (!l) continue;
    let m;
    if (!res.type && !res.props.length && SIZE_RE.test(l)) { res.type = l.replace(/[*_]/g, ''); last = null; continue; }
    if (isAbilityLine(l)) { abilLines.push(l); last = null; continue; }
    if ((m = l.match(SECTION_RE))) { section = { title: titleCase(m[1]), entries: [] }; res.sections.push(section); last = null; continue; }
    if (section.title === '' && (m = l.match(PROP_RE))) { last = { label: m[1], value: m[2].trim() }; res.props.push(last); continue; }
    if (last && 'text' in last && (/^[a-z(0-9]/.test(l) || !ends(last.text))) { last.text += ` ${l}`; continue; }
    if (last && 'value' in last && /^[a-z(0-9]/.test(l)) { last.value += ` ${l}`; continue; }
    const lead = l.match(/^(?:\*\*_?)?([A-Z][^.:]{0,60}?)\.(?:_?\*\*)?\s+(?=\S)/);
    last = lead && lead[1].split(/\s+/).length <= 8
      ? { lead: lead[1].replace(/[*_]/g, ''), text: l.slice(lead[0].length) }
      : { lead: '', text: l.replace(/^\*\*_?|_?\*\*$/g, '') };
    section.entries.push(last);
  }
  if (abilLines.length) {
    const all = abilLines.join(' ');
    const scores = [...all.matchAll(ABIL_SCORE_RE)];
    const rows = [...all.matchAll(ABIL_ROW_RE)];
    const fix = v => (v == null ? null : v.replace(/[−–]/, '-').replace(/^(\d)/, '+$1'));
    if (scores.length === 6) res.abilities = scores.map((x, k) => ({ ab: ABIL[k], score: x[1], mod: fix(x[2]), save: fix(x[3]) || fix(x[2]) }));
    else if (rows.length === 6) res.abilities = rows.map(x => ({ ab: x[1].toUpperCase(), score: x[2], mod: fix(x[3]), save: fix(x[4]) || fix(x[3]) }));
    else res.sections[0].entries.unshift(...abilLines.map(t => ({ lead: '', text: t })));
  }
  res.sections = res.sections.filter(s => s.title || s.entries.length);
  return res;
};

// Stat block -> pasteable lines (used by spellToText and search).
export const statBlockText = sb => [sb.name, ...(sb.lines || [])].filter(Boolean).join('\n');

// ---------- block parser ----------

const parseBlock = (nameLine, header, lines) => {
  const warnings = [];
  const fields = {};
  let i = 0;
  // Header-rest: classes in parentheses, sometimes "(ritual)" in 2014 copies.
  let classes = [];
  let headerRitual = false;
  if (header) {
    const groups = [...header.rest.matchAll(/\(([^)]*)\)/g)].map(m => m[1]);
    for (const g of groups) {
      if (/^ritual$/i.test(g.trim())) { headerRitual = true; continue; }
      classes.push(...g.split(/,|\band\b/).map(c => titleCase(c.trim())).filter(Boolean));
    }
    classes = [...new Set(classes)].sort();
    if (!classes.length) warnings.push('No classes found in the level line (expected e.g. "(Sorcerer, Wizard)")');
  }
  // Field lines (any order, blank lines allowed, label and value may be on separate lines).
  while (i < lines.length) {
    const line = lines[i];
    if (!line) { i++; continue; }
    const f = fieldOf(line);
    if (!f || fields[f.key] != null) break;
    let value = f.value;
    i++;
    if (!value) { while (i < lines.length && !lines[i]) i++; value = lines[i] || ''; i++; }
    while (f.key === 'comp' && parenBalance(value) > 0 && i < lines.length && lines[i]) value += ` ${lines[i++]}`;
    fields[f.key] = value;
  }
  const spell = {
    id: slugify(nameLine), name: nameLine,
    level: header ? header.level : null, school: header ? header.school : null, classes,
    cast: { unit: 'action', text: 'Action' }, ritual: headerRitual,
    range: { text: '', kind: 'special', feet: null }, area: null,
    comp: { v: false, s: false, m: null },
    dur: { text: '', conc: false, minutes: null, rounds: null },
    attack: null, save: null, damage: [], upcast: null, cantripUpgrade: null,
    text: '', source: 'PHB 2024', hasText: true
  };
  if (!nameLine) warnings.push('Missing spell name');
  if (!header) warnings.push('Missing level/school line (e.g. "Level 3 Evocation (Wizard)" or "Evocation Cantrip (Wizard)")');

  if (fields.cast != null) {
    const { cast, ritual } = parseCast(fields.cast);
    spell.cast = cast; spell.ritual = spell.ritual || ritual;
    if (cast.unit === 'longer' && !/\d|minute|hour/i.test(cast.text)) warnings.push(`Casting time "${fields.cast}" not recognised (saved as "longer")`);
  } else warnings.push('Missing casting time (assumed Action)');

  if (fields.range != null) {
    const { range, area, known } = parseRange(fields.range);
    spell.range = range; spell.area = area;
    if (!known) warnings.push(`Range "${fields.range}" not recognised (saved as special)`);
  } else warnings.push('Missing range');

  if (fields.comp != null) {
    const { comp, known } = parseComponents(fields.comp);
    spell.comp = comp;
    if (!known) warnings.push(`Components "${fields.comp}" not recognised`);
  } else warnings.push('Missing components');

  if (fields.dur != null) {
    const { dur, known } = parseDuration(fields.dur);
    spell.dur = dur;
    if (!known) warnings.push(`Duration "${fields.dur}" not recognised (no timer)`);
  } else warnings.push('Missing duration');

  const { spellLines: bodyLines, blocks: statBlocks, extra: statExtra } = splitStatBlocks(lines.slice(i));
  if (statBlocks.length) spell.statBlocks = statBlocks;
  // A short title-like line after a blank line is probably another spell missing its level/school line.
  bodyLines.forEach((l, k) => {
    if (k > 0 && !bodyLines[k - 1] && l && l.length <= 40 && !/[.:;,!?]$/.test(l) && /^[A-Z][\w'/-]*(\s+[A-Z][\w'/-]*|\s+(of|the|and|to|from))*$/.test(l)) {
      warnings.push(`"${l}" looks like another spell name but has no "Level N School" line after it, so it was kept as rules text`);
    }
  });
  const paras = [...toParagraphs(bodyLines), ...statExtra];
  const body = [];
  for (const p of paras) {
    if (UPCAST_RE.test(p)) spell.upcast = (spell.upcast ? `${spell.upcast} ` : '') + p.replace(UPCAST_RE, '').trim();
    else if (CANTRIP_RE.test(p)) spell.cantripUpgrade = (spell.cantripUpgrade ? `${spell.cantripUpgrade} ` : '') + p.replace(CANTRIP_RE, '').trim();
    else body.push(markLeadIn(p));
  }
  if (spell.level === 0 && spell.upcast && !spell.cantripUpgrade) { spell.cantripUpgrade = spell.upcast; spell.upcast = null; }
  spell.text = body.join('\n');
  if (!spell.text) warnings.push('No rules text found');

  const plain = spell.text.replace(/\*+_?|_?\*+/g, '');
  if (!spell.area) spell.area = areaFrom(plain);
  spell.attack = findAttack(plain);
  spell.save = findSave(plain);
  spell.damage = findDamage(plain);
  return { spell, warnings };
};

// Lines some sites (e.g. wikidot) add around a spell: "Source: Player's Handbook", "Spell Lists. Cleric, Wizard".
const SOURCE_LINE_RE = /^Source:\s/i;
const SPELL_LISTS_RE = /^\**_?Spell Lists\.?_?\**:?\s*(.+)$/i;
const withSpellLists = (block, body) => {
  const keep = [];
  let lists = null;
  for (const l of body) { const m = l.match(SPELL_LISTS_RE); if (m) lists = m[1]; else keep.push(l); }
  const result = block(keep);
  if (lists && !result.spell.classes.length) {
    result.spell.classes = lists.split(/,|\band\b/).map(c => titleCase(c.replace(/\(.*?\)/g, '').trim())).filter(Boolean);
  }
  return result;
};

export const parseSpellBlocks = text => {
  const lines = normalise(text).filter(l => !SOURCE_LINE_RE.test(l));
  const headers = [];
  lines.forEach((l, idx) => { const h = l && matchHeader(l); if (h) headers.push({ idx, h }); });
  if (!headers.length) {
    const nonEmpty = lines.findIndex(Boolean);
    if (nonEmpty < 0) return [];
    return [withSpellLists(body => parseBlock(cleanName(lines[nonEmpty]), null, body), lines.slice(nonEmpty + 1))];
  }
  // The name is the last non-empty line before each header line.
  const starts = headers.map(({ idx, h }) => {
    let n = idx - 1;
    while (n >= 0 && !lines[n]) n--;
    return { nameIdx: n, idx, h };
  });
  const names = starts.map((s, k) => (s.nameIdx >= 0 && (k === 0 || s.nameIdx > starts[k - 1].idx) ? cleanName(lines[s.nameIdx]) : ''));
  return starts.map((s, k) => {
    const end = k + 1 < starts.length ? (starts[k + 1].nameIdx >= 0 ? starts[k + 1].nameIdx : starts[k + 1].idx) : lines.length;
    const body = lines.slice(s.idx + 1, end);
    // Web pages often repeat the next spell's title on its own line before a breadcrumb ("Friends" then
    // "Home » All Spells » Friends"); drop trailing lines that are just the next spell's name.
    const next = (names[k + 1] || '').toLowerCase();
    while (body.length && (!body[body.length - 1] || (next && cleanName(body[body.length - 1]).toLowerCase() === next))) body.pop();
    return withSpellLists(b => parseBlock(names[k], s.h, b), body);
  });
};

const cleanName = l => {
  // "Home » All Spells » Blade Ward" (breadcrumb) -> "Blade Ward"
  const n = String(l || '').split(/\s*[»›]\s*/).pop().replace(/^#+\s*/, '').replace(/[*_]/g, '').trim();
  return n && n === n.toUpperCase() && /[A-Z]/.test(n) ? titleCase(n) : n;
};

// ---------- serializer (spell -> pasteable block) ----------

export const spellToText = s => {
  const header = s.level === 0 ? `${s.school} Cantrip` : `Level ${s.level} ${s.school}`;
  const cls = s.classes && s.classes.length ? ` (${s.classes.join(', ')})` : '';
  let cast = s.cast?.text || 'Action';
  if (s.cast?.cond) cast += `, ${s.cast.cond}`;
  if (s.ritual) cast += ' or Ritual';
  let range = s.range?.text || 'Special';
  if (s.area && s.range?.kind === 'self' && !/\(/.test(range)) range += ` (${s.area.text.replace('-ft ', '-foot ')})`;
  const c = s.comp || {};
  const comp = [c.v && 'V', c.s && 'S', c.m && (c.m.text ? `M (${c.m.text})` : 'M')].filter(Boolean).join(', ');
  const out = [s.name, `${header}${cls}`, `Casting Time: ${cast}`, `Range: ${range}`, `Components: ${comp || 'None'}`,
    `Duration: ${s.dur?.text || 'Special'}`, ...String(s.text || '').split(/\n+/).filter(Boolean)];
  (s.statBlocks || []).forEach(sb => out.push('', statBlockText(sb)));
  if (s.upcast) out.push(`Using a Higher-Level Spell Slot. ${s.upcast}`);
  if (s.cantripUpgrade) out.push(`Cantrip Upgrade. ${s.cantripUpgrade}`);
  return out.join('\n');
};
