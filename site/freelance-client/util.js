// Freelance Client Tool: pure helpers (no Supabase, no side effects at load).
// Shared by the admin app (re-exported from app.js) and the public client
// share page (/plan/), which must never load the admin Supabase client.

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function money(n) {
  const v = Number(n || 0);
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

// Light formatting for free-text (Terms / Notes) in printed docs.
// - a short line (<=32 chars, <=4 words, no trailing punctuation) that sits on
//   its own after a blank line, with content under it, becomes a bold header
// - **bold** and *italic* work inline
// Output is safe HTML (text is escaped; only known tags are added).
export function formatDoc(raw) {
  if (!raw) return '';
  const inline = (s) => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
  const lines = String(raw).split('\n');
  return lines.map((line, i) => {
    const t = line.trim();
    const next = (lines[i + 1] || '').trim();
    const prev = (lines[i - 1] || '').trim();
    const isHeader = t.length > 0 && t.length <= 32 && t.split(/\s+/).length <= 4
      && !/[.,;:!?]$/.test(t) && next.length > 0 && prev.length === 0;
    return isHeader ? `<b class="doc-sec">${inline(t)}</b>` : inline(line);
  }).join('\n');
}

// Timezone-safe: parse a 'YYYY-MM-DD' column as LOCAL midnight, never UTC.
export function parseDate(d) {
  if (!d) return null;
  if (d instanceof Date) return d;
  const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, day);
}
export function todayISO() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
export function toISO(date) {
  const d = date instanceof Date ? date : parseDate(date);
  if (!d) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function fmtDate(d, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  const dt = parseDate(d);
  return dt ? dt.toLocaleDateString('en-US', opts) : '';
}
export function fmtMonth(d) {
  const dt = parseDate(d);
  return dt ? dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '';
}
export function addMonths(d, n) {
  const dt = parseDate(d);
  return new Date(dt.getFullYear(), dt.getMonth() + n, 1);
}
export function firstOfMonth(d) {
  const dt = parseDate(d) || new Date();
  return new Date(dt.getFullYear(), dt.getMonth(), 1);
}
export function daysBetween(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / 86400000);
}

export function debounce(fn, ms = 250) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function qs(name) {
  return new URLSearchParams(location.search).get(name);
}

export function toast(msg, kind = 'ok') {
  const t = document.createElement('div');
  t.className = `fc-toast fc-toast--${kind}`;
  t.textContent = msg;
  // A modal <dialog> renders in the top layer and would cover a normally-stacked
  // toast. If one is open, append the toast INSIDE it (same top-layer subtree) so
  // the message is visible; when that dialog closes, move the toast to the body so
  // a "saved" confirmation still shows after the dialog is dismissed.
  const openDialog = document.querySelector('dialog[open]');
  if (openDialog) {
    t.classList.add('fc-toast--float');
    openDialog.appendChild(t);
    openDialog.addEventListener('close', () => {
      if (t.isConnected) { t.classList.remove('fc-toast--float'); ensureToastBox().appendChild(t); }
    }, { once: true });
  } else {
    ensureToastBox().appendChild(t);
  }
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 2800);
}
function ensureToastBox() {
  let box = document.getElementById('fc-toast');
  if (!box) { box = document.createElement('div'); box.id = 'fc-toast'; document.body.appendChild(box); }
  return box;
}

// Status badges — classes defined in styles.css (fills vs. outlines, no color-only).
export function invoiceBadge(inv) {
  const overdue = inv.status === 'sent' && inv.due_date && parseDate(inv.due_date) < parseDate(todayISO());
  const s = overdue ? 'overdue' : inv.status;
  const label = { draft: 'Draft', sent: 'Sent', paid: 'Paid', void: 'Void', overdue: 'Overdue' }[s] || s;
  return `<span class="fc-badge fc-badge--inv-${s}">${label}</span>`;
}
export function quoteBadge(q) {
  const label = { draft: 'Draft', sent: 'Sent', accepted: 'Accepted', declined: 'Declined', expired: 'Expired' }[q.status] || q.status;
  return `<span class="fc-badge fc-badge--q-${q.status}">${label}</span>`;
}

export async function confirmAction(message) {
  return window.confirm(message);
}

// ---------------------------------------------------------------------------
// Theme (light / dark). An inline <head> script sets the initial value before
// paint; this only toggles + persists it.
// ---------------------------------------------------------------------------
export function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}
export function setTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('fc-theme', t); } catch (e) { /* private mode */ }
}
export function toggleTheme() {
  setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
}
export const SUN = '<svg class="fc-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
export const MOON = '<svg class="fc-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
