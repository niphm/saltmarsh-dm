// Run: node --test tests/
// Samples are short invented/paraphrased spells in the 2024 PHB layout (no copyrighted rules text).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpellBlocks, spellToText, slugify, structureStatBlock } from '../js/spellparse.js';

const EMBER_LANCE = `Ember Lance
Level 3 Evocation (Sorcerer, Wizard)
Casting Time: Action
Range: 150 feet
Components: V, S, M (a pinch of soot)
Duration: Instantaneous
A spear of flame leaps from your hand. Make a ranged spell attack against a creature within range. On a hit, the target takes 6d6 Fire damage.
Using a Higher-Level Spell Slot. The damage increases by 1d6 for each spell slot level above 3.`;

const FROST_NIP = `Frost Nip
Evocation Cantrip (Druid, Sorcerer, Wizard)
Casting Time: Action
Range: 60 feet
Components: V, S
Duration: Instantaneous
Biting cold wraps one creature you can see within range. The target must succeed on a Constitution saving throw or take 1d8 Cold damage.
Cantrip Upgrade. The damage increases by 1d8 when you reach levels 5 (2d8), 11 (3d8), and 17 (4d8).`;

const WARDING_FLASH = `Warding Flash
Level 2 Abjuration (Cleric, Paladin)
Casting Time: Reaction, which you take when a creature you can see hits you with an attack roll
Range: Self (15-foot Cube)
Components: V
Duration: 1 round
Light bursts from you. Each creature in the Cube makes a Dexterity saving throw, taking 2d8 Radiant damage and 2d8 Thunder damage on a failed save or half as much on a successful one. You also gain a +2 bonus to AC until the start of your next turn; a creature hit by this takes another 1d8 Radiant damage.`;

// Hard-wrapped like a PDF copy, ritual, costly consumed material split across lines, lead-in paragraph.
const SCRYING_POOL = `SCRYING POOL
Level 4 Divination (Bard, Wizard)
Casting Time: 1 minute or Ritual
Range: Touch
Components: V, S, M (a silver bowl of
water worth 50+ GP, which the spell consumes)
Duration: Concentration, up to 10 minutes
You touch a still pool and it shows a place you have
seen before. You can see and hear through the pool as if
you were standing there.
Second Sight. While the spell lasts, you can end it early as a
Bonus Action to learn whether any creature there is invisible.`;

const SECOND_PASTE = `${EMBER_LANCE}

Mist Step Variant
Level 2 Conjuration (Sorcerer, Warlock, Wizard)
Casting Time: Bonus Action
Range: Self
Components: V
Duration: Instantaneous
You vanish in silver mist and reappear in an unoccupied space you can see within 30 feet.

Far Signal
Level 1 Divination (Ranger)
Casting Time: 10 minutes
Range: 1 mile
Components: S
Duration: 8 hours
A creature you choose knows your direction.

Watchful Gaze
Level 5 Enchantment (Warlock)
Casting Time: Action
Range: Sight
Components: V, S
Duration: Until dispelled
One creature you can see makes a Wisdom saving throw. On a failed save, it is charmed.`;

test('slugify matches SRD id conventions', () => {
  assert.equal(slugify("Hunter's Mark"), 'hunters-mark');
  assert.equal(slugify('Blindness/Deafness'), 'blindnessdeafness');
  assert.equal(slugify("Heroes' Feast"), 'heroes-feast');
});

test('levelled evocation with attack, damage, upcast', () => {
  const [r, ...more] = parseSpellBlocks(EMBER_LANCE);
  assert.equal(more.length, 0);
  assert.deepEqual(r.warnings, []);
  const s = r.spell;
  assert.equal(s.id, 'ember-lance');
  assert.equal(s.name, 'Ember Lance');
  assert.equal(s.level, 3);
  assert.equal(s.school, 'Evocation');
  assert.deepEqual(s.classes, ['Sorcerer', 'Wizard']);
  assert.deepEqual(s.cast, { unit: 'action', text: 'Action' });
  assert.equal(s.ritual, false);
  assert.deepEqual(s.range, { text: '150 feet', kind: 'feet', feet: 150 });
  assert.equal(s.area, null);
  assert.deepEqual(s.comp, { v: true, s: true, m: { text: 'a pinch of soot', costGp: null, consumed: false } });
  assert.deepEqual(s.dur, { text: 'Instantaneous', conc: false, minutes: 0, rounds: null });
  assert.equal(s.attack, 'ranged');
  assert.equal(s.save, null);
  assert.deepEqual(s.damage, [{ dice: '6d6', type: 'Fire' }]);
  assert.equal(s.upcast, 'The damage increases by 1d6 for each spell slot level above 3.');
  assert.equal(s.cantripUpgrade, null);
  assert.ok(!s.text.includes('Higher-Level'));
  assert.equal(s.source, 'PHB 2024');
  assert.equal(s.hasText, true);
});

test('cantrip with save and cantrip upgrade', () => {
  const [{ spell: s, warnings }] = parseSpellBlocks(FROST_NIP);
  assert.deepEqual(warnings, []);
  assert.equal(s.level, 0);
  assert.equal(s.school, 'Evocation');
  assert.deepEqual(s.classes, ['Druid', 'Sorcerer', 'Wizard']);
  assert.equal(s.save, 'Constitution');
  assert.deepEqual(s.damage, [{ dice: '1d8', type: 'Cold' }]);
  assert.match(s.cantripUpgrade, /^The damage increases by 1d8/);
  assert.equal(s.upcast, null);
  assert.equal(s.text.split('\n').length, 1);
});

test('reaction with condition, self area, 1 round, deduped damage', () => {
  const [{ spell: s, warnings }] = parseSpellBlocks(WARDING_FLASH);
  assert.deepEqual(warnings, []);
  assert.deepEqual(s.cast, { unit: 'reaction', text: 'Reaction', cond: 'which you take when a creature you can see hits you with an attack roll' });
  assert.deepEqual(s.range, { text: 'Self', kind: 'self', feet: null });
  assert.deepEqual(s.area, { shape: 'cube', size: 15, text: '15-ft Cube' });
  assert.deepEqual(s.comp, { v: true, s: false, m: null });
  assert.deepEqual(s.dur, { text: '1 round', conc: false, minutes: 0.1, rounds: 1 });
  assert.equal(s.save, 'Dexterity');
  assert.deepEqual(s.damage, [{ dice: '2d8', type: 'Radiant' }, { dice: '2d8', type: 'Thunder' }]);
});

test('PDF hard wraps, ritual, consumed costly material, concentration, lead-in', () => {
  const [{ spell: s, warnings }] = parseSpellBlocks(SCRYING_POOL);
  assert.deepEqual(warnings, []);
  assert.equal(s.name, 'Scrying Pool');
  assert.equal(s.id, 'scrying-pool');
  assert.deepEqual(s.cast, { unit: 'longer', text: '1 Minute' });
  assert.equal(s.ritual, true);
  assert.deepEqual(s.range, { text: 'Touch', kind: 'touch', feet: null });
  assert.deepEqual(s.comp.m, { text: 'a silver bowl of water worth 50+ GP, which the spell consumes', costGp: 50, consumed: true });
  assert.deepEqual(s.dur, { text: 'Concentration, up to 10 minutes', conc: true, minutes: 10, rounds: 100 });
  const paras = s.text.split('\n');
  assert.equal(paras.length, 2);
  assert.match(paras[0], /^You touch a still pool .* standing there\.$/);
  assert.match(paras[1], /^\*\*_Second Sight\._\*\* While the spell lasts/);
  assert.equal(s.area, null);
  assert.deepEqual(s.damage, []);
});

test('multiple spells in one paste, bonus action, miles, sight, until dispelled', () => {
  const res = parseSpellBlocks(SECOND_PASTE);
  assert.deepEqual(res.map(r => r.spell.id), ['ember-lance', 'mist-step-variant', 'far-signal', 'watchful-gaze']);
  res.forEach(r => assert.deepEqual(r.warnings, [], r.spell.name));
  const [lance, step, signal, gaze] = res.map(r => r.spell);
  assert.equal(lance.upcast, 'The damage increases by 1d6 for each spell slot level above 3.');
  assert.ok(!lance.text.includes('Mist Step'));
  assert.equal(step.cast.unit, 'bonus');
  assert.equal(step.cast.text, 'Bonus Action');
  assert.equal(step.range.kind, 'self');
  assert.deepEqual(signal.cast, { unit: 'longer', text: '10 Minutes' });
  assert.deepEqual(signal.range, { text: '1 mile', kind: 'miles', feet: 5280 });
  assert.deepEqual(signal.dur, { text: '8 hours', conc: false, minutes: 480, rounds: null });
  assert.deepEqual(signal.comp, { v: false, s: true, m: null });
  assert.equal(gaze.range.kind, 'sight');
  assert.deepEqual(gaze.dur, { text: 'Until dispelled', conc: false, minutes: null, rounds: null });
  assert.equal(gaze.save, 'Wisdom');
});

test('missing fields produce warnings', () => {
  const [{ spell, warnings }] = parseSpellBlocks(`Half Spell
Level 1 Illusion (Wizard)
Casting Time: Action
A faint shimmer appears.`);
  assert.equal(spell.level, 1);
  assert.ok(warnings.includes('Missing range'));
  assert.ok(warnings.includes('Missing components'));
  assert.ok(warnings.includes('Missing duration'));
  const [{ warnings: w2 }] = parseSpellBlocks('Just a name\nsome text');
  assert.ok(w2.some(w => /level\/school/.test(w)));
  assert.deepEqual(parseSpellBlocks('  \n '), []);
});

test('label and value on separate lines (D&D Beyond style copy)', () => {
  const [{ spell: s, warnings }] = parseSpellBlocks(`Quick Ward
Level 1 Abjuration (Cleric)
Casting Time
Bonus Action
Range
30 feet
Components
V, S
Duration
Concentration, up to 1 minute
A creature you choose gains a shimmering ward.`);
  assert.deepEqual(warnings, []);
  assert.equal(s.cast.unit, 'bonus');
  assert.equal(s.range.feet, 30);
  assert.deepEqual(s.dur, { text: 'Concentration, up to 1 minute', conc: true, minutes: 1, rounds: 10 });
});

test('spellToText round-trips', () => {
  for (const sample of [EMBER_LANCE, FROST_NIP, WARDING_FLASH, SCRYING_POOL]) {
    const [{ spell }] = parseSpellBlocks(sample);
    const [{ spell: again, warnings }] = parseSpellBlocks(spellToText(spell));
    assert.deepEqual(warnings, []);
    assert.deepEqual(again, spell);
  }
});

test('warns about a name-like line without a level line', () => {
  const [{ warnings }] = parseSpellBlocks(`${FROST_NIP}\n\nBroken Thing\nSome text without a header.`);
  assert.ok(warnings.some(w => w.includes('"Broken Thing" looks like another spell name')));
});

test('wikidot-style pages: Source and Spell Lists lines', () => {
  const r = parseSpellBlocks(`Grave Chill\nSource: Player's Handbook\nNecromancy Cantrip\nCasting Time: Action\nRange: 30 feet\nComponents: V\nDuration: Instantaneous\nA chill strikes one creature, which makes a Constitution saving throw or takes 1d6 Cold damage.\nSpell Lists. Sorcerer, Wizard\n\nMist Step\nSource: Player's Handbook\nLevel 2 Conjuration\nCasting Time: Bonus Action\nRange: Self\nComponents: V\nDuration: Instantaneous\nYou vanish in mist and reappear up to 30 feet away.\nSpell Lists. Wizard`);
  assert.equal(r.length, 2);
  assert.equal(r[0].spell.id, 'grave-chill');
  assert.deepEqual(r[0].spell.classes, ['Sorcerer', 'Wizard']);
  assert.ok(!/Spell Lists|Source/.test(r[0].spell.text));
  assert.equal(r[1].spell.name, 'Mist Step');
  assert.equal(r[1].spell.level, 2);
});

test('breadcrumb names and repeated page titles are cleaned up', () => {
  const r = parseSpellBlocks(`Grave Chill\nHome » All Spells » Grave Chill\nNecromancy Cantrip (Wizard)\nCasting Time: Action\nRange: 30 feet\nComponents: V\nDuration: Instantaneous\nA chill strikes.\n\nMist Step\nHome » All Spells » Mist Step\nLevel 2 Conjuration (Wizard)\nCasting Time: Bonus Action\nRange: Self\nComponents: V\nDuration: Instantaneous\nYou vanish.`);
  assert.equal(r.length, 2);
  assert.equal(r[0].spell.id, 'grave-chill');
  assert.equal(r[0].spell.text, 'A chill strikes.');
  assert.deepEqual(r[0].warnings, []);
  assert.equal(r[1].spell.name, 'Mist Step');
});

const SUMMON = `Call Puddle Spirit
Level 2 Conjuration (Druid, Wizard)
Casting Time: Action
Range: 60 feet
Components: V, S, M (a wet pebble worth 100+ GP)
Duration: Concentration, up to 1 hour
You call a little spirit of rainwater. It uses the Puddle Spirit stat block below and obeys your commands.
Puddle Spirit
Small Elemental, Neutral
Armor Class: 10 + the spell's level
Hit Points: 8 + 4 for each spell level
above 2
Speed: 20 ft., Swim 40 ft.
STR (Mod/Save)\tDEX\tCON\tINT\tWIS\tCHA
12 (+1/+1)\t14 (+2/+2)\t13 (+1/+1)\t4 (−3/−3)\t10 (+0/+0)\t6 (−2/−2)
Senses: Passive Perception 10
Languages: Understands the languages you know
Challenge Rating: None (XP 0; PB equals your Proficiency Bonus)
Traits
Slippery. The spirit can move through a space as narrow as
1 inch without squeezing.
Actions
Splash. Melee Attack Roll: Bonus equals your spell attack modifier, reach 5 ft. Hit: 1d6 + 2 Bludgeoning damage.
Using a Higher-Level Spell Slot. Use the slot's level for the spell's level in the stat block.`;

test('summoning spells: stat block is split from the rules text', () => {
  const [r] = parseSpellBlocks(SUMMON);
  const s = r.spell;
  assert.deepEqual(r.warnings, []);
  assert.equal(s.text, 'You call a little spirit of rainwater. It uses the Puddle Spirit stat block below and obeys your commands.');
  assert.deepEqual(s.damage, []);  // Bludgeoning comes from the creature, not the spell
  assert.equal(s.upcast, "Use the slot's level for the spell's level in the stat block.");
  assert.equal(s.statBlocks.length, 1);
  assert.equal(s.statBlocks[0].name, 'Puddle Spirit');
  const sb = structureStatBlock(s.statBlocks[0]);
  assert.equal(sb.type, 'Small Elemental, Neutral');
  assert.deepEqual(sb.props.map(p => p.label), ['Armor Class', 'Hit Points', 'Speed', 'Senses', 'Languages', 'Challenge Rating']);
  assert.equal(sb.props[1].value, '8 + 4 for each spell level above 2');
  assert.deepEqual(sb.abilities.map(a => `${a.ab} ${a.score} ${a.mod} ${a.save}`), ['STR 12 +1 +1', 'DEX 14 +2 +2', 'CON 13 +1 +1', 'INT 4 -3 -3', 'WIS 10 +0 +0', 'CHA 6 -2 -2']);
  assert.deepEqual(sb.sections.map(x => x.title), ['Traits', 'Actions']);
  assert.equal(sb.sections[0].entries[0].lead, 'Slippery');
  assert.equal(sb.sections[0].entries[0].text, 'The spirit can move through a space as narrow as 1 inch without squeezing.');
  assert.equal(sb.sections[1].entries[0].lead, 'Splash');
  // Edit round-trip keeps the stat block
  const [again] = parseSpellBlocks(spellToText(s));
  assert.deepEqual(again.spell.statBlocks, s.statBlocks);
  assert.equal(again.spell.upcast, s.upcast);
});

test('stat block in D&D Beyond style (AC/HP, ability rows)', () => {
  const text = SUMMON.replace(/Armor Class: /, 'AC ').replace(/Hit Points: /, 'HP ')
    .replace(/STR \(Mod\/Save\).*\n.*\n/, 'Str 12 +1 +1 Dex 14 +2 +2 Con 13 +1 +1\nInt 4 −3 −3 Wis 10 +0 +0 Cha 6 −2 −2\n');
  const sb = structureStatBlock(parseSpellBlocks(text)[0].spell.statBlocks[0]);
  assert.equal(sb.props[0].label, 'AC');
  assert.deepEqual(sb.abilities.map(a => a.mod), ['+1', '+2', '+1', '-3', '+0', '-2']);
});
