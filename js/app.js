// Boot + router. Routes: #/spells[?filters], #/npcs, #/npcs/<id>, #/import
import { bus } from './bus.js';
import { store, auth } from './store.js';
import { loadSpells } from './data.js';
import * as spellbook from './spellbook.js';
import * as npc from './npc.js';
import * as account from './account.js';

const views = ['spells', 'npcs', 'import'];
const titles = { spells: 'Spellbook', npcs: 'NPCs', import: 'Import spells' };

export const parseRoute = () => {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const [view = 'spells', id] = path.split('/');
  return { view: views.includes(view) ? view : 'spells', id, query };
};

const route = () => {
  const r = parseRoute();
  views.forEach(v => { document.getElementById(`view-${v}`).hidden = v !== r.view; });
  document.querySelectorAll('[data-route]').forEach(a => {
    if (a.dataset.route === r.view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  document.getElementById('pageTitle').textContent = titles[r.view];
  document.getElementById('npcBar').hidden = r.view !== 'spells';
  document.getElementById('npcPanel').hidden = r.view !== 'spells';
  bus.emit('route', r);
};

const gate = () => {
  const locked = auth.configured && !auth.user;
  document.getElementById('view-login').hidden = !locked;
  document.getElementById('appBody').hidden = locked;
  document.querySelector('.app-nav').hidden = locked;
};

const boot = async () => {
  await store.init();
  account.init();
  gate();
  bus.on('auth:change', gate);
  await loadSpells();
  spellbook.init(document.getElementById('view-spells'));
  npc.init();
  window.addEventListener('hashchange', route);
  route();
};

boot().catch(err => {
  console.error(err);
  document.getElementById('view-spells').innerHTML = `<div class="empty">Something went wrong loading the spellbook.<br>${String(err.message || err)}</div>`;
});
