// Login view (#view-login), account button/menu (#accountSlot) and the private spell import view (#view-import).
// See docs/ARCHITECTURE.md. Non-SRD spell text pasted here lives only in the store ('privateSpells'):
// localStorage + the DM's Supabase account (RLS). It is never part of the repository.
import { bus, escapeHtml, formatText, toast } from './bus.js';
import { store, auth } from './store.js';
import { parseSpellBlocks, spellToText, slugify, SCHOOLS } from './spellparse.js';
import { getSpell, missingSpells } from './data.js';

const $ = (sel, root = document) => root.querySelector(sel);
const SOURCES = ['PHB 2024', 'Homebrew'];
const SAMPLE = `Fireball
Level 3 Evocation (Sorcerer, Wizard)
Casting Time: Action
Range: 150 feet
Components: V, S, M (a ball of bat guano and sulfur)
Duration: Instantaneous
First paragraph of rules text...
Second paragraph...
Using a Higher-Level Spell Slot. The damage increases by...`;

const ICON_USER = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-4.4 0-8 2.3-8 5.2V21h16v-1.8c0-2.9-3.6-5.2-8-5.2Z"/></svg>';
const SYNC_LABEL = {
  local: 'Local mode', 'signed-out': 'Signed out', syncing: 'Syncing...', synced: 'Synced', pending: 'Saving...',
  offline: 'Offline: changes saved on this device', error: 'Sync error: will retry'
};

let preview = [];        // [{ spell, warnings, include, key }]
let editingId = null;    // id of the saved spell loaded back into the textarea
let confirmDeleteId = null;
let clearConfirmTimer = null;

export function init() {
  renderLogin();
  renderAccountSlot();
  renderImport();

  bus.on('auth:change', () => { renderAccountSlot(); resetLogin(); renderModeNote(); renderSaved(); });
  bus.on('store:sync', updateSyncIndicator);
  bus.on('store:change', ({ key }) => { if (key === 'privateSpells') { renderSaved(); if (preview.length) renderPreview(); } });
  bus.on('route', () => closeMenu());
  document.addEventListener('click', e => { if (!e.target.closest('.acct')) closeMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(true); });
}

// ======================= Login =======================

function renderLogin() {
  const root = document.getElementById('view-login');
  if (!root) return;
  root.innerHTML = `
    <div class="login-wrap">
      <div class="card login-card">
        <h2 class="login-title">Saltmarsh DM</h2>
        <p class="login-sub">Sign in to open your spellbook and NPCs.</p>
        <form class="stack" id="loginForm" novalidate>
          <div>
            <label class="label" for="loginEmail">Email</label>
            <input class="field" id="loginEmail" name="email" type="email" inputmode="email" autocomplete="username"
              autocapitalize="off" autocorrect="off" spellcheck="false" required>
          </div>
          <div>
            <label class="label" for="loginPassword">Password</label>
            <input class="field" id="loginPassword" name="password" type="password" autocomplete="current-password" required>
          </div>
          <button class="button primary login-btn" type="submit" id="loginSubmit">Sign in</button>
        </form>
        <div class="login-or" aria-hidden="true"><span>or</span></div>
        <button class="button login-btn" type="button" id="loginMagic">Email me a magic link</button>
        <form class="login-code" id="loginCodeForm" hidden novalidate>
          <label class="label" for="loginCode">Code from the email</label>
          <div class="login-code-row">
            <input class="field" id="loginCode" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10"
              pattern="[0-9]*" placeholder="123456">
            <button class="button" type="submit">Verify</button>
          </div>
        </form>
        <p class="status login-status" id="loginStatus" role="status" aria-live="polite"></p>
      </div>
    </div>`;

  const form = $('#loginForm', root);
  const email = $('#loginEmail', root);
  const pw = $('#loginPassword', root);
  const status = $('#loginStatus', root);
  const say = (msg, kind = '') => { status.textContent = msg; status.dataset.kind = kind; };
  const busy = on => root.querySelectorAll('button').forEach(b => { b.disabled = on; });
  const validEmail = () => /^\S+@\S+\.\S+$/.test(email.value.trim());

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!validEmail()) { say('Enter your email address.', 'error'); email.focus(); return; }
    if (!pw.value) { say('Enter your password, or use the magic link below.', 'error'); pw.focus(); return; }
    busy(true); say('Signing in...');
    const { error } = await auth.signInWithPassword(email.value, pw.value);
    busy(false);
    if (error) say(friendly(error), 'error');
    else { say(''); pw.value = ''; }
  });

  $('#loginMagic', root).addEventListener('click', async () => {
    if (!validEmail()) { say('Enter your email address first.', 'error'); email.focus(); return; }
    busy(true); say('Sending link...');
    const { error } = await auth.signInWithOtp(email.value);
    busy(false);
    if (error) { say(friendly(error), 'error'); return; }
    say('Check your email for the sign-in link. On the home-screen app, type the code from the email here instead.', 'ok');
    $('#loginCodeForm', root).hidden = false;
  });

  $('#loginCodeForm', root).addEventListener('submit', async e => {
    e.preventDefault();
    const code = $('#loginCode', root).value.trim();
    if (!/^\d{6,10}$/.test(code)) { say('Enter the 6-digit code from the email.', 'error'); return; }
    busy(true); say('Checking code...');
    const { error } = await auth.verifyOtp(email.value, code);
    busy(false);
    if (error) say(friendly(error), 'error'); else say('');
  });
}

function resetLogin() {
  const status = $('#loginStatus');
  if (status && !auth.user) return; // keep messages while still signed out
  if (status) status.textContent = '';
  const code = $('#loginCodeForm');
  if (code) code.hidden = true;
}

const friendly = err => {
  const m = String(err?.message || err || 'Something went wrong.');
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (/signups? not allowed|user not found/i.test(m)) return 'No account for that email.';
  if (/rate limit|too many/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  if (/expired|invalid.*(otp|token)/i.test(m)) return 'That code has expired or is wrong. Request a new link.';
  if (/failed to fetch|network/i.test(m)) return 'Could not reach the server. Check your connection.';
  return m;
};

// ======================= Account button / menu =======================

function renderAccountSlot() {
  const slot = document.getElementById('accountSlot');
  if (!slot) return;
  if (!auth.configured) {
    slot.innerHTML = `
      <span class="acct acct-local">
        <a class="nav-link acct-import" href="#/import" data-route="import" title="Import spells (local mode: saved on this device only)">
          <span>Import</span><small>Local mode</small>
        </a>
      </span>`;
    return;
  }
  if (!auth.user) { slot.innerHTML = ''; return; }
  slot.innerHTML = `
    <span class="acct">
      <button class="acct-btn" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="acctMenu" aria-label="Account">
        ${ICON_USER}<span class="acct-dot" aria-hidden="true"></span>
      </button>
      <div class="acct-menu" id="acctMenu" hidden>
        <div class="acct-head">
          <div class="acct-email">${escapeHtml(auth.user.email || 'Signed in')}</div>
          <div class="acct-sync" role="status"></div>
        </div>
        <a class="acct-item" href="#/import">Import spells</a>
        <button class="acct-item" type="button" data-acct="sync">Sync now</button>
        <button class="acct-item" type="button" data-acct="signout">Sign out</button>
        <button class="acct-item acct-danger" type="button" data-acct="signout-clear">Sign out and clear this device</button>
      </div>
    </span>`;
  const btn = $('.acct-btn', slot);
  btn.addEventListener('click', e => { e.stopPropagation(); toggleMenu(); });
  $('.acct-menu', slot).addEventListener('click', onMenuClick);
  updateSyncIndicator(store.status);
}

function toggleMenu(force) {
  const menu = $('#acctMenu');
  const btn = $('.acct-btn');
  if (!menu || !btn) return;
  const open = force ?? menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (!open) resetClearConfirm();
}
function closeMenu(focusButton = false) {
  const menu = $('#acctMenu');
  if (menu && !menu.hidden) { toggleMenu(false); if (focusButton) $('.acct-btn')?.focus(); }
}

async function onMenuClick(e) {
  const a = e.target.closest('a.acct-item');
  if (a) { closeMenu(); return; }
  const b = e.target.closest('[data-acct]');
  if (!b) return;
  e.stopPropagation();
  const act = b.dataset.acct;
  if (act === 'sync') { await store.sync(); toast(SYNC_LABEL[store.status.state] || 'Synced'); return; }
  if (act === 'signout') { closeMenu(); await auth.signOut(); toast('Signed out'); return; }
  if (act === 'signout-clear') {
    if (b.dataset.confirm !== '1') {
      b.dataset.confirm = '1';
      b.textContent = 'Tap again: remove local data from this device';
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = setTimeout(resetClearConfirm, 4000);
      return;
    }
    closeMenu();
    await auth.signOut({ clearLocal: true });
    toast('Signed out and cleared this device');
  }
}
function resetClearConfirm() {
  clearTimeout(clearConfirmTimer);
  const b = document.querySelector('[data-acct="signout-clear"]');
  if (b) { b.dataset.confirm = ''; b.textContent = 'Sign out and clear this device'; }
}

function updateSyncIndicator(st = store.status) {
  const state = st?.state || 'local';
  const dot = $('.acct-dot');
  if (dot) dot.dataset.state = state;
  const label = $('.acct-sync');
  if (label) {
    label.textContent = SYNC_LABEL[state] || state;
    label.dataset.state = state;
    if (st?.error && state === 'error') label.title = st.error;
  }
}

// ======================= Import view =======================

function renderImport() {
  const root = document.getElementById('view-import');
  if (!root) return;
  root.innerHTML = `
    <div class="imp stack">
      <section class="card">
        <h2 class="card-title">Import private spells</h2>
        <p class="imp-lead">Paste spells copied from your own Player's Handbook or D&amp;D Beyond. Non-SRD spell text is
          stored privately in your account (only you can read it) and cached on this device. It is never published with the app.</p>
        <p class="imp-mode" id="impMode"></p>
        <details class="imp-help">
          <summary>Expected format</summary>
          <pre class="imp-sample">${escapeHtml(SAMPLE)}</pre>
          <p>Paste several spells at once; start each with its name line followed by the
            "Level N School (Classes)" or "School Cantrip (Classes)" line. "Casting Time: 1 minute or Ritual",
            "Reaction, which you take when...", "Concentration, up to 1 minute" and "Cantrip Upgrade." are understood.</p>
          <p>Bulk import: paste as many spells as you like in one go. When copying from a website, include each spell's name
            line above it; "Source: ..." and "Spell Lists. ..." lines are handled. Saved spells replace their "Needs text" placeholders.</p>
        </details>
        <label class="label imp-label" for="impText">Spell text</label>
        <textarea class="field imp-text" id="impText" rows="10" spellcheck="false" autocapitalize="off" autocomplete="off"
          autocorrect="off" placeholder="Paste one or more spells here"></textarea>
        <div class="imp-controls">
          <div class="imp-source">
            <label class="label" for="impSource">Source</label>
            <select class="field" id="impSource">${SOURCES.map(s => `<option>${escapeHtml(s)}</option>`).join('')}</select>
          </div>
          <button class="button primary" type="button" id="impPreviewBtn">Preview</button>
          <button class="button ghost" type="button" id="impClear">Clear</button>
        </div>
        <p class="status" id="impStatus" role="status" aria-live="polite"></p>
      </section>

      <section class="stack" id="impPreview" aria-label="Preview"></section>

      <div class="imp-savebar" id="impSaveBar" hidden>
        <button class="button primary" type="button" id="impSave">Save</button>
        <span class="imp-savenote" id="impSaveNote"></span>
      </div>

      <section class="card">
        <h2 class="card-title">Spells that need text <span class="imp-count" id="impMissingCount"></span></h2>
        <p class="imp-lead">2024 spells that aren't in the SRD, so the app only knows their name and level. Tap one to start its
          entry above, paste the full spell from your book, then Preview and Save. This list is a best-effort guess; tell Claude if a
          spell is missing or shouldn't be here.</p>
        <div class="imp-missing" id="impMissing"></div>
      </section>

      <section class="card">
        <h2 class="card-title">Saved private spells <span class="imp-count" id="impCount"></span></h2>
        <div id="impSaved"></div>
        <div class="imp-backup">
          <button class="button small" type="button" id="impExport">Export JSON</button>
          <label class="button small imp-file">Import JSON
            <input type="file" id="impFile" accept="application/json,.json" class="sr-only">
          </label>
        </div>
        <p class="status" id="impBackupStatus" role="status" aria-live="polite"></p>
      </section>
    </div>`;

  $('#impPreviewBtn', root).addEventListener('click', runPreview);
  $('#impClear', root).addEventListener('click', () => {
    $('#impText').value = ''; preview = []; editingId = null; renderPreview(); setStatus('');
  });
  $('#impSource', root).addEventListener('change', () => { if (preview.length) renderPreview(); });
  $('#impSave', root).addEventListener('click', savePreview);
  $('#impPreview', root).addEventListener('change', e => {
    const cb = e.target.closest('input[data-include]');
    if (!cb) return;
    const p = preview[Number(cb.dataset.include)];
    if (p) { p.include = cb.checked; cb.closest('.imp-card')?.classList.toggle('is-excluded', !cb.checked); updateSaveBar(); }
  });
  $('#impSaved', root).addEventListener('click', onSavedClick);
  $('#impExport', root).addEventListener('click', exportJson);
  $('#impFile', root).addEventListener('change', importJson);

  $('#impMissing', root).addEventListener('click', e => {
    const b = e.target.closest('[data-missing]');
    if (b) startEntry(b.dataset.missing);
  });
  bus.on('data:ready', renderMissing);
  bus.on('route', r => {
    if (r.view !== 'import') return;
    const name = new URLSearchParams(r.query || '').get('name');
    if (name) startEntry(name);
  });

  renderModeNote();
  renderSaved();
  renderMissing();
}

function renderMissing() {
  const el = $('#impMissing');
  if (!el) return;
  const list = missingSpells();
  $('#impMissingCount').textContent = list.length ? `(${list.length})` : '';
  el.innerHTML = list.length
    ? list.map(s => `<button class="chip" type="button" data-missing="${escapeHtml(s.name)}">${escapeHtml(s.name)} <small>${s.level === 0 ? 'C' : 'L' + s.level}</small></button>`).join('')
    : '<p class="imp-lead">All caught up: every listed spell has text.</p>';
}

// Prefill the textarea with a spell's name so the pasted text lands under it.
function startEntry(name) {
  const ta = $('#impText');
  if (!ta) return;
  if (!ta.value.trim() || confirmReplaceStub(ta.value)) ta.value = `${name}\n`;
  editingId = null;
  setStatus(`Paste the rest of "${name}" under its name (starting with the "Level N School (Classes)" line), then Preview.`, 'ok');
  ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}
const confirmReplaceStub = v => v.trim().split('\n').length <= 1;

const setStatus = (msg, kind = '') => { const el = $('#impStatus'); if (el) { el.textContent = msg; el.dataset.kind = kind; } };

function renderModeNote() {
  const el = $('#impMode');
  if (!el) return;
  if (!auth.configured) {
    el.dataset.kind = 'local';
    el.innerHTML = '<strong>Local mode:</strong> saved spells are kept only in this browser on this device until Supabase is configured (see supabase/README.md). Use Export JSON to keep a backup.';
  } else if (auth.user) {
    el.dataset.kind = 'synced';
    el.innerHTML = `Signed in as <strong>${escapeHtml(auth.user.email)}</strong>. Saved spells sync to your private account.`;
  } else {
    el.dataset.kind = 'local';
    el.textContent = 'Sign in to sync saved spells.';
  }
}

// ---------- preview ----------

function runPreview() {
  const text = $('#impText').value;
  if (!text.trim()) { preview = []; renderPreview(); setStatus('Paste at least one spell first.', 'error'); return; }
  const results = parseSpellBlocks(text);
  const seen = new Map();
  preview = results.map((r, i) => {
    const valid = Boolean(r.spell.name && r.spell.id && Number.isInteger(r.spell.level) && r.spell.school);
    const warnings = r.warnings.slice();
    if (seen.has(r.spell.id)) warnings.push(`Same name as spell #${seen.get(r.spell.id) + 1} in this paste; the later one wins.`);
    seen.set(r.spell.id, i);
    return { ...r, warnings, valid, include: valid };
  });
  renderPreview();
  const n = preview.length;
  const warn = preview.filter(p => p.warnings.length).length;
  setStatus(n ? `Found ${n} spell${n === 1 ? '' : 's'}${warn ? `, ${warn} with warnings` : ''}. Check the cards, then save.` : 'No spells found.', n ? 'ok' : 'error');
  $('#impPreview').firstElementChild?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const source = () => $('#impSource')?.value || 'PHB 2024';
const savedSpells = () => store.get('privateSpells');
const levelSchool = s => (s.level === 0 ? `${s.school} cantrip` : `Level ${s.level} ${s.school}`);

const compText = c => [c.v && 'V', c.s && 'S', c.m && `M${c.m.text ? ` (${c.m.text})` : ''}`].filter(Boolean).join(', ') || 'None';

function renderPreview() {
  const root = $('#impPreview');
  if (!root) return;
  const saved = new Map(savedSpells().map(s => [s.id, s]));
  root.innerHTML = preview.map((p, i) => {
    const s = p.spell;
    const existing = saved.get(s.id);
    const srd = !existing && getSpell(s.id)?.source === 'SRD 5.2.1';
    const notes = [];
    if (existing && s.id !== editingId) notes.push(`Replaces your saved "${existing.name}"`);
    if (existing && s.id === editingId) notes.push('Updates the spell you are editing');
    if (srd) notes.push('Overrides the SRD version of this spell');
    if (editingId && s.id !== editingId && preview.length === 1 && saved.has(editingId)) notes.push(`Renamed: replaces "${saved.get(editingId).name}"`);
    const m = s.comp.m;
    const mTags = m ? [m.costGp != null && `${m.costGp}+ GP`, m.consumed && 'consumed'].filter(Boolean) : [];
    const rows = [
      ['Casting time', `${escapeHtml(s.cast.text)}${s.cast.cond ? `, ${escapeHtml(s.cast.cond)}` : ''}${s.ritual ? ' <span class="imp-tag">Ritual</span>' : ''}`],
      ['Range', `${escapeHtml(s.range.text || '?')} <span class="imp-dim">(${escapeHtml(s.range.kind)}${s.range.feet != null ? `, ${s.range.feet} ft` : ''})</span>`],
      s.area && ['Area', escapeHtml(s.area.text)],
      ['Components', `${escapeHtml(compText(s.comp))}${mTags.map(t => ` <span class="imp-tag">${escapeHtml(t)}</span>`).join('')}`],
      ['Duration', `${escapeHtml(s.dur.text || '?')}${s.dur.conc ? ' <span class="imp-tag imp-conc">Conc.</span>' : ''}${s.dur.rounds != null ? ` <span class="imp-dim">(${s.dur.rounds} rnd)</span>` : ''}`],
      (s.attack || s.save) && ['Attack / save', escapeHtml([s.attack && `${s.attack} spell attack`, s.save && `${s.save} save`].filter(Boolean).join(', '))],
      s.damage.length && ['Damage', escapeHtml(s.damage.map(d => `${d.dice || ''} ${d.type}`.trim()).join(', '))],
      s.upcast && ['Higher level', escapeHtml(s.upcast)],
      s.cantripUpgrade && ['Cantrip upgrade', escapeHtml(s.cantripUpgrade)],
      s.statBlocks?.length && ['Stat block', s.statBlocks.map(b => `${escapeHtml(b.name || 'Creature')} <span class="imp-dim">(${b.lines.length} lines)</span>`).join(', ')]
    ].filter(Boolean);
    const paras = s.text ? s.text.split('\n') : [];
    return `
      <article class="card imp-card${p.valid ? '' : ' is-invalid'}${p.include ? '' : ' is-excluded'}">
        <header class="imp-card-head">
          <div>
            <h3 class="imp-card-title">${escapeHtml(s.name || 'Untitled')}</h3>
            <div class="imp-card-meta">${p.valid ? escapeHtml(levelSchool(s)) : 'Level/school not found'}${s.classes.length ? ` &middot; ${escapeHtml(s.classes.join(', '))}` : ''} &middot; ${escapeHtml(source())}</div>
          </div>
          ${p.valid ? `<label class="imp-include"><input type="checkbox" data-include="${i}" ${p.include ? 'checked' : ''}> Save</label>` : ''}
        </header>
        ${notes.map(n => `<p class="imp-replace">${escapeHtml(n)}</p>`).join('')}
        ${p.valid ? '' : '<p class="imp-error">Can\'t save: needs a name line followed by a "Level N School" or "School Cantrip" line.</p>'}
        ${p.warnings.length ? `<ul class="imp-warnings">${p.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : ''}
        <dl class="imp-fields">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
        ${paras.length ? `<details class="imp-rules"><summary>Rules text (${paras.length} paragraph${paras.length === 1 ? '' : 's'})</summary>
          ${paras.map(t => `<p>${formatText(t)}</p>`).join('')}</details>` : ''}
        <div class="imp-id">id: ${escapeHtml(s.id || '?')}</div>
      </article>`;
  }).join('');
  updateSaveBar();
}

function selectedSpells() {
  // Later duplicates win.
  const byId = new Map();
  preview.filter(p => p.valid && p.include).forEach(p => byId.set(p.spell.id, p.spell));
  return [...byId.values()];
}

function updateSaveBar() {
  const bar = $('#impSaveBar');
  if (!bar) return;
  const list = selectedSpells();
  bar.hidden = !preview.length;
  const btn = $('#impSave');
  btn.disabled = !list.length;
  btn.textContent = `Save ${list.length} spell${list.length === 1 ? '' : 's'}`;
  const saved = new Set(savedSpells().map(s => s.id));
  const replacing = list.filter(s => saved.has(s.id)).length;
  $('#impSaveNote').textContent = replacing ? `${replacing} will replace saved spell${replacing === 1 ? '' : 's'} with the same name.` : '';
}

function savePreview() {
  const list = selectedSpells();
  if (!list.length) return;
  const src = source();
  const now = Date.now();
  const all = savedSpells().slice();
  const index = new Map(all.map((s, i) => [s.id, i]));
  let replaced = 0;
  // Editing a single spell that was renamed: the new entry takes the original's place instead of adding a second one.
  const renameFrom = editingId && list.length === 1 && list[0].id !== editingId && index.has(editingId) ? index.get(editingId) : -1;
  for (const s of list) {
    const rec = { ...s, source: src, hasText: true, updatedAt: now };
    if (index.has(s.id)) { all[index.get(s.id)] = rec; replaced++; }
    else if (renameFrom >= 0) { all[renameFrom] = rec; replaced++; }
    else { index.set(s.id, all.length); all.push(rec); }
  }
  if (renameFrom >= 0 && index.has(list[0].id)) all.splice(renameFrom, 1); // renamed onto another saved spell
  store.set('privateSpells', all);
  const n = list.length;
  toast(`Saved ${n} spell${n === 1 ? '' : 's'}`);
  setStatus(`Saved ${n} spell${n === 1 ? '' : 's'}${replaced ? ` (${replaced} replaced)` : ''}${!auth.configured ? ' on this device' : ''}.`, 'ok');
  $('#impText').value = '';
  preview = [];
  editingId = null;
  renderPreview();
}

// ---------- saved list ----------

function renderSaved() {
  const root = $('#impSaved');
  if (!root) return;
  const list = savedSpells().slice().sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || String(a.name).localeCompare(String(b.name)));
  $('#impCount').textContent = list.length ? `(${list.length})` : '';
  if (!list.length) {
    root.innerHTML = '<p class="imp-empty">No private spells yet. Paste some above.</p>';
    return;
  }
  root.innerHTML = `<ul class="imp-saved">${list.map(s => {
    const id = escapeHtml(s.id);
    if (s.id === confirmDeleteId) {
      return `<li class="imp-saved-row is-confirm">
        <span class="imp-saved-name">Delete <strong>${escapeHtml(s.name)}</strong>?</span>
        <span class="imp-saved-actions">
          <button class="button small danger" type="button" data-imp="del-yes" data-id="${id}">Delete</button>
          <button class="button small ghost" type="button" data-imp="del-no" data-id="${id}">Cancel</button>
        </span></li>`;
    }
    return `<li class="imp-saved-row">
      <span class="imp-saved-name"><strong>${escapeHtml(s.name)}</strong>
        <small>${escapeHtml(Number.isInteger(s.level) && s.school ? levelSchool(s) : '')} &middot; ${escapeHtml(s.source || '')}</small></span>
      <span class="imp-saved-actions">
        <button class="button small" type="button" data-imp="edit" data-id="${id}">Edit</button>
        <button class="button small ghost" type="button" data-imp="del" data-id="${id}" aria-label="Delete ${escapeHtml(s.name)}">Delete</button>
      </span></li>`;
  }).join('')}</ul>`;
}

function onSavedClick(e) {
  const b = e.target.closest('[data-imp]');
  if (!b) return;
  const id = b.dataset.id;
  const spell = savedSpells().find(s => s.id === id);
  switch (b.dataset.imp) {
    case 'edit': {
      if (!spell) return;
      editingId = id;
      $('#impText').value = spellToText(spell);
      const sel = $('#impSource');
      if (spell.source && ![...sel.options].some(o => o.value === spell.source)) sel.append(new Option(spell.source, spell.source));
      if (spell.source) sel.value = spell.source;
      runPreview();
      setStatus(`Editing "${spell.name}". Change the text, Preview, then Save.`, 'ok');
      $('#impText').scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('#impText').focus({ preventScroll: true });
      break;
    }
    case 'del': confirmDeleteId = id; renderSaved(); break;
    case 'del-no': confirmDeleteId = null; renderSaved(); break;
    case 'del-yes':
      confirmDeleteId = null;
      store.set('privateSpells', savedSpells().filter(s => s.id !== id));
      if (editingId === id) editingId = null;
      toast(`Deleted ${spell?.name || 'spell'}`);
      break;
  }
}

// ---------- JSON backup ----------

function exportJson() {
  const spells = savedSpells();
  const payload = { app: 'saltmarsh-dm', kind: 'privateSpells', exported: new Date().toISOString(), count: spells.length, spells };
  const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: `saltmarsh-private-spells-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  backupStatus(`Exported ${spells.length} spell${spells.length === 1 ? '' : 's'}. Keep this file private.`, 'ok');
}

const backupStatus = (msg, kind = '') => { const el = $('#impBackupStatus'); if (el) { el.textContent = msg; el.dataset.kind = kind; } };

async function importJson(e) {
  const input = e.target;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const raw = Array.isArray(data) ? data : data.spells || data.privateSpells || [];
    if (!Array.isArray(raw)) throw new Error('No spells array in this file.');
    const good = raw.map(normalizeSpell).filter(Boolean);
    if (!good.length) throw new Error('No valid spells found in this file.');
    const all = savedSpells().slice();
    const index = new Map(all.map((s, i) => [s.id, i]));
    let added = 0, replaced = 0;
    for (const s of good) {
      if (index.has(s.id)) { all[index.get(s.id)] = s; replaced++; } else { index.set(s.id, all.length); all.push(s); added++; }
    }
    store.set('privateSpells', all);
    const skipped = raw.length - good.length;
    backupStatus(`Imported ${good.length}: ${added} new, ${replaced} replaced${skipped ? `, ${skipped} skipped (invalid)` : ''}.`, 'ok');
  } catch (err) {
    backupStatus(`Import failed: ${err.message || err}`, 'error');
  } finally {
    input.value = '';
  }
}

// Fill in the contract shape so a hand-edited or older backup can't break filtering in data.js.
function normalizeSpell(x) {
  if (!x || typeof x !== 'object' || !x.name) return null;
  const level = Number(x.level);
  const school = SCHOOLS.find(s => s.toLowerCase() === String(x.school || '').toLowerCase());
  if (!Number.isInteger(level) || level < 0 || level > 9 || !school) return null;
  const cast = x.cast && typeof x.cast === 'object' ? x.cast : {};
  const range = x.range && typeof x.range === 'object' ? x.range : {};
  const comp = x.comp && typeof x.comp === 'object' ? x.comp : {};
  const dur = x.dur && typeof x.dur === 'object' ? x.dur : {};
  return {
    ...x,
    id: String(x.id || slugify(x.name)),
    name: String(x.name),
    level, school,
    classes: Array.isArray(x.classes) ? x.classes.map(String) : [],
    cast: { ...cast, unit: ['action', 'bonus', 'reaction', 'longer'].includes(cast.unit) ? cast.unit : 'action', text: String(cast.text || 'Action') },
    ritual: !!x.ritual,
    range: { text: String(range.text || ''), kind: range.kind || 'special', feet: Number.isFinite(range.feet) ? range.feet : null },
    area: x.area && typeof x.area === 'object' ? x.area : null,
    comp: { v: !!comp.v, s: !!comp.s, m: comp.m && typeof comp.m === 'object' ? { text: String(comp.m.text || ''), costGp: Number.isFinite(comp.m.costGp) ? comp.m.costGp : null, consumed: !!comp.m.consumed } : null },
    dur: { text: String(dur.text || ''), conc: !!dur.conc, minutes: Number.isFinite(dur.minutes) ? dur.minutes : null, rounds: Number.isFinite(dur.rounds) ? dur.rounds : null },
    attack: x.attack === 'melee' || x.attack === 'ranged' ? x.attack : null,
    save: x.save || null,
    damage: Array.isArray(x.damage) ? x.damage.filter(d => d && d.type).map(d => ({ dice: d.dice || null, type: String(d.type) })) : [],
    upcast: x.upcast || null,
    statBlocks: Array.isArray(x.statBlocks) ? x.statBlocks.filter(b => b && Array.isArray(b.lines)).map(b => ({ name: String(b.name || ''), lines: b.lines.map(String) })) : undefined,
    cantripUpgrade: x.cantripUpgrade || null,
    text: String(x.text || ''),
    source: String(x.source || 'PHB 2024'),
    hasText: true
  };
}
