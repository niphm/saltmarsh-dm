// Tiny event bus shared by all modules. See docs/ARCHITECTURE.md for event names.
const target = new EventTarget();
export const bus = {
  on(name, fn) { const h = e => fn(e.detail); target.addEventListener(name, h); return () => target.removeEventListener(name, h); },
  emit(name, detail = {}) { target.dispatchEvent(new CustomEvent(name, { detail })); }
};

export const escapeHtml = v => String(v ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
export const formatText = v => escapeHtml(v)
  .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^*])\*([^*\n]+?)\*/g, '$1<em>$2</em>');

let toastTimer;
export const toast = msg => {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.append(el); }
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
};
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
