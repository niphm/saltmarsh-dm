# Saltmarsh DM: architecture and module contract

Static site (GitHub Pages), plain HTML/CSS/vanilla JS ES modules, **no build step, no npm deps at runtime**.
Supabase JS is loaded from a CDN (`https://esm.sh/@supabase/supabase-js@2`) only inside `js/store.js`.

Target device: **iPhone 13 Pro Max (428 x 926 CSS px, safe-area insets)** during play. Laptop (>= 900px) for NPC setup.
Inputs use font-size 16px (no iOS zoom). Tap targets >= 44px in play controls. Use `env(safe-area-inset-*)`.

## Files and owners

| File | Owner | Purpose |
|---|---|---|
| `index.html` | core | App shell: header, views, script tag for `js/app.js` |
| `css/base.css` | core | Tokens (HSL, driven by `--h`), shared components |
| `css/spellbook.css` | spellbook | Toolbar, filters, spell cards, desktop layout |
| `css/npc.css` | npc | NPC bar, NPC panel (slots, effects), NPC editor |
| `css/account.css` | account | Login view, import view |
| `js/app.js` | core | Boot, router (`#/spells`, `#/npcs`, `#/npcs/<id>`, `#/import`), wires modules |
| `js/bus.js` | core | Tiny event bus |
| `js/data.js` | core | Loads `data/spells.json` + private spells, derives tags, `getSpell(id)` |
| `js/spellbook.js` | spellbook | Spell list view, multi-filter, search, sort, URL state |
| `js/npc.js` | npc | NPC model, colors, editor view, NPC bar/panel, cast/slots/effects/rests/undo |
| `js/store.js` | account | Local-first persistence + Supabase sync + auth |
| `js/account.js` | account | Login view, account menu, import (paste non-SRD spells) view |
| `js/spellparse.js` | account | Parser for pasted PHB/D&D Beyond spell blocks -> spell objects |
| `supabase/migrations/*.sql` | account | Tables + RLS |

## Spell object (data/spells.json `spells[]`, and private spells)

```js
{ id, name, level /*0-9*/, school /*'Evocation'*/, classes: ['Wizard'],
  cast: { unit: 'action'|'bonus'|'reaction'|'longer', text: 'Action', cond?: 'which you take when…' },
  ritual: bool,
  range: { text: '150 feet', kind: 'feet'|'self'|'touch'|'sight'|'unlimited'|'miles'|'special', feet: number|null },
  area: { shape, size, text: '20-ft Sphere' } | null,
  comp: { v: bool, s: bool, m: { text, costGp: number|null, consumed: bool } | null },
  dur: { text: 'Concentration, up to 1 minute', conc: bool, minutes: number|null, rounds: number|null },
  attack: 'melee'|'ranged'|null, save: 'Dexterity'|null,
  damage: [{ dice: '8d6'|null, type: 'Fire' }],
  upcast: string|null, cantripUpgrade: string|null,
  text: 'rules text, paragraphs separated by \n',
  source: 'SRD 5.2.1'|'PHB 2024'|'Homebrew', hasText: true }
```

Private (non-SRD / homebrew) spells have the same shape, live in the store collection `privateSpells`, and are
merged by `data.js`. A private spell with the same `id` as an SRD spell overrides it.

## Bus events (`js/bus.js`: `bus.on(name, fn)`, `bus.emit(name, detail)`)

- `data:ready` — spells loaded / reloaded (after private spells change).
- `store:change` `{ key }` — a store collection changed (local or from sync).
- `auth:change` `{ user }` — signed in / out.
- `npc:active` `{ npc }` — active NPC changed (null = none). Spellbook re-renders cards; theme hue updated.
- `npc:change` `{ npc }` — active NPC's slots/effects/spells changed. Spellbook re-renders cast controls.

## store.js API (account owner)

```js
import { store, auth } from './store.js';
await store.init();                 // loads localStorage, starts sync if signed in
store.get('npcs')                   // -> array (never undefined; default [])
store.set('npcs', array)            // saves locally immediately, queues Supabase upsert, emits store:change
// collections: 'npcs' (array of NPC objects), 'privateSpells' (array of spell objects),
//              'notes' (object spellId -> { note, fav }), 'presets' (array { id, name, hash }), 'prefs' (object)
auth.configured                     // bool: js/config.js has a Supabase URL + anon key
auth.user                           // null | { id, email }
auth.signInWithPassword(email, pw), auth.signInWithOtp(email), auth.signOut()
```

When Supabase is not configured, the app runs in **local mode** (localStorage only, no login gate) so it can be
developed and demoed. When configured, the app requires sign-in before showing anything (DM-only).

## npc.js API (npc owner)

```js
import * as npc from './npc.js';
npc.init({ root })                 // mounts NPC bar into #npcBar and panel into #npcPanel; editor view into #view-npcs
npc.active()                        // active NPC object or null
npc.castControls(spell)             // HTML string inserted into an expanded spell card when an NPC is active
                                    // (Cast button(s) / slot picker / "Add to NPC"). Uses data-npc-action attributes;
                                    // npc.js handles clicks via delegation on document.
npc.knows(spell.id)                 // bool for the active NPC (used by spellbook's "Known by NPC" filter)
npc.renderEditor(id)                // route #/npcs/<id>
```

NPC object: `{ id, name, role, color /*hue 0-359*/, ability, saveDc, attackBonus,
  spells: [{ id, usage: 'slot'|'at_will'|'per_day', perDay, used }],
  slots: { '1': { max, used }, … '9': {…} }, pact: { level, max, used } | null,
  effects: [{ id, spellId|null, label, conc: bool, roundsLeft|null, durText, note, startedAt }],
  log: [{ at, spellId, level, effectId|null, action }], inRoster: bool, notes, updatedAt }`

## Theme

`css/base.css` defines everything from `--h` (hue, default 212 blue). `npc.js` sets
`document.documentElement.style.setProperty('--h', npc.color)` on `npc:active` (and removes it for none), and
adds `data-npc-active` on `<html>`. All modules must use the tokens, never hard-coded colors (except damage-red
and concentration-gold tokens, which are fixed).
