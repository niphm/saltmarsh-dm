# Saltmarsh DM

A private, DM-only spellbook and NPC spell tracker for D&D 5e (2024 rules), built for Jesse's Saltmarsh campaign.

- **Spellbook:** all SRD 5.2.1 spells with full text, plus non-SRD spells the DM imports privately. Multi-select filters (OR within a group, AND across groups) for level, class, school, damage type, save, concentration and more; full-text search; shareable URL state.
- **NPC tracker:** create NPC casters, assign spells, set spell slots, then pick an NPC on the Spellbook page during play to cast, track slots, concentration and lingering effects, rests and undo. Each NPC has its own colour and the whole page re-hues to it.
- **Private data:** sign-in with Supabase; NPCs, notes and imported spell text are stored per user under Row Level Security and cached locally for offline play.

Live: https://niphm.github.io/saltmarsh-dm/

## Development
Static site, no build step. `python3 -m http.server 8765` and open http://localhost:8765. Leave `js/config.js` empty to run in local mode (no sign-in, localStorage only).

- `node scripts/import-srd.mjs` rebuilds `data/spells.json` from the Open5e SRD 5.2.1 fixture.
- `node --test tests/*.test.mjs` runs tests.
- Architecture and module contract: `docs/ARCHITECTURE.md`. Supabase setup: `supabase/README.md`.

## Licensing
Code: MIT. Spell data: see CREDITS.md. Non-SRD spell text is never committed to this repository.
