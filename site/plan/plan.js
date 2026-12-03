// Client share page: one calendar, reachable only by its share token.
//
// The token lives in the URL fragment (/plan/#k=…). Browsers never send the
// fragment to the server, so it stays out of host logs and Referer headers.
// There's no login and no session: every read and write goes through the
// token-checked functions in schema freelance_share, which can reach this one
// calendar and nothing else. This page never loads the admin app or its client.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.47.10/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../freelance-client/config.js';
import { esc, toast, currentTheme, toggleTheme, SUN, MOON } from '../freelance-client/util.js';
import { boardHTML, printHTML, attachBoard, rangeLabel } from '../freelance-client/calendar-render.js';

// Names offered by "Who's editing?" (first client to use sharing: TRU Studio).
const EDITORS = ['Daniel', 'Lanie'];
const EDITOR_KEY = 'fc-plan-editor';
const OPTS = { by: true, days: true, focus: true, ideas: true, place: true };

const app = document.getElementById('app');
const token = new URLSearchParams(location.hash.slice(1)).get('k') || '';

const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
async function rpc(fn, args) {
  const { data, error } = await sb.schema('freelance_share').rpc(fn, { p_token: token, ...args });
  if (error) throw error;
  return data;
}

// ---- who's editing (remembered per browser; if storage is blocked, asked once per visit) ----
let editor = null;
try { editor = localStorage.getItem(EDITOR_KEY); } catch (e) { /* storage blocked */ }
function setEditor(name) {
  editor = name;
  try { localStorage.setItem(EDITOR_KEY, name); } catch (e) { /* keep for this visit only */ }
}

// Every write is sent with the editor's name (stored as updated_by). If nobody
// has picked a name yet (the first-visit dialog was dismissed), ask first, then
// carry on with the same save.
async function whoFor() {
  if (editor) return editor;
  const name = await openWho();
  if (!name) throw new Error("Pick who's editing first.");
  return name;
}
const api = {
  saveEntry: async (e) => rpc('save_entry', { p_id: e.id || null, p_date: e.date, p_kind: e.kind, p_title: e.title, p_detail: e.detail || null, p_editor: await whoFor() }),
  deleteEntry: async (id) => rpc('delete_entry', { p_id: id, p_editor: await whoFor() }),
  saveFocus: async (month, bullets) => rpc('save_focus', { p_month: month, p_bullets: bullets, p_editor: await whoFor() }),
  saveIdea: async (i) => rpc('save_idea', { p_id: i.id || null, p_month: i.month, p_text: i.text, p_done: !!i.done, p_sort: i.sort_order ?? 0, p_editor: await whoFor() }),
  deleteIdea: async (id) => rpc('delete_idea', { p_id: id, p_editor: await whoFor() }),
};

// ---- data ----
let M = null;   // one object for the page's life: the board keeps a reference to it
async function load() {
  const d = await rpc('get_calendar', {});
  if (!d) throw Object.assign(new Error('invalid_link'), { code: '28000' });
  const next = {
    cal: d.calendar, clientName: d.client_name || '',
    postTypes: d.post_types || [], entries: d.entries || [], monthFocus: d.month_focus || [],
    notes: d.notes || [], ideas: d.ideas || [],
  };
  if (M) Object.assign(M, next); else M = next;
}
const isInvalid = (e) => !!e && (e.code === '28000' || e.message === 'invalid_link');

// ---- screens ----
function showInvalid() {
  document.title = 'Link not active';
  app.innerHTML = '<div class="fc-login"><div class="fc-login-card"><p style="margin:0">This link isn\'t active anymore. Ask Rob for a new one.</p></div></div>';
}
function showLoadError() {
  app.innerHTML = '<div class="fc-login"><div class="fc-login-card"><p style="margin:0">This plan didn\'t load. Check your connection and refresh the page.</p></div></div>';
}

const paintBoard = () => { const b = document.getElementById('board'); if (b) b.innerHTML = boardHTML(M, OPTS); };
const paintWho = () => { const n = document.getElementById('who-name'); if (n) n.textContent = editor || 'choose'; };
const paintTheme = () => {
  const l = document.querySelector('#theme-btn span');
  if (l) l.textContent = currentTheme() === 'dark' ? 'Light mode' : 'Dark mode';
};

function page() {
  const { cal } = M;
  document.title = `${cal.title || 'Content Plan'} · ${M.clientName}`;
  app.innerHTML = `
    <main class="fc-main">
      <div class="fc-screen">
        <div class="fc-page-head fc-no-print plan-head">
          <div>
            <h1>${esc(cal.title) || 'Content Plan'}</h1>
            <p class="fc-muted plan-sub">${esc(M.clientName)}${cal.platform ? ` · ${esc(cal.platform)}` : ''}<br>${esc(rangeLabel(cal))}</p>
          </div>
          <div class="fc-spacer"></div>
          <div class="plan-actions">
            <button type="button" class="fc-btn fc-btn--ghost fc-btn--sm" id="who-btn">Editing as: <b id="who-name"></b> ▾</button>
            <button type="button" class="fc-theme-toggle plan-theme" id="theme-btn" aria-label="Toggle light or dark mode">${SUN}${MOON}<span></span></button>
            <button type="button" class="fc-btn fc-btn--sm" id="print-btn">Print / Save PDF</button>
          </div>
        </div>
        <p class="fc-muted fc-no-print plan-help">Tap any day to add a note, a key moment, or a replacement post. Changes save right away and show up for everyone with this link.</p>
        <div id="board" class="cal-board"></div>
      </div>
      <div id="printblock" class="fc-print"></div>
      <dialog id="dlg" class="fc-dialog"></dialog>
      <dialog id="who-dlg" class="fc-dialog"></dialog>
    </main>`;

  attachBoard(document.getElementById('board'), {
    model: M,
    api,
    can: OPTS,
    dialog: document.getElementById('dlg'),
    rerender: paintBoard,
    onStale: async () => { try { await load(); paintBoard(); } catch (e) { if (isInvalid(e)) showInvalid(); } },
    onInvalid: showInvalid,
  });
  document.getElementById('who-btn').addEventListener('click', () => openWho());
  document.getElementById('theme-btn').addEventListener('click', () => { toggleTheme(); paintTheme(); });
  document.getElementById('print-btn').addEventListener('click', () => {
    document.getElementById('printblock').innerHTML = printHTML(M);
    window.print();
  });
  paintBoard(); paintWho(); paintTheme();
}

// "Who's editing?" has its own dialog so it can open on top of an entry form
// without losing what was typed. Resolves with the chosen name, or null if
// it's closed without picking one.
function openWho() {
  const dlg = document.getElementById('who-dlg');
  const other = editor && !EDITORS.includes(editor) ? editor : '';
  dlg.innerHTML = `<div class="fc-dialog-body">
    <button type="button" class="fc-dialog-x" data-x aria-label="Close">&times;</button>
    <h2 style="margin:0 0 6px">Who's editing?</h2>
    <p class="fc-muted" style="margin:0 0 14px">Your name shows next to the changes you make.</p>
    <div class="fc-row" style="margin-bottom:8px">${EDITORS.map((n) => `<button type="button" class="fc-btn${editor === n ? ' fc-btn--primary' : ''}" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>
    <label class="fc-field"><span>Someone else</span><input id="who-other" maxlength="40" placeholder="Your name" value="${esc(other)}" /></label>
    <div class="fc-row"><button type="button" class="fc-btn fc-btn--primary" id="who-save">Continue</button></div>
  </div>`;
  return new Promise((resolve) => {
    let picked = null;
    const pick = (name) => { picked = name; setEditor(name); dlg.close(); };
    dlg.querySelectorAll('[data-name]').forEach((b) => b.addEventListener('click', () => pick(b.dataset.name)));
    dlg.querySelector('#who-save').addEventListener('click', () => {
      const v = dlg.querySelector('#who-other').value.trim();
      if (!v) { toast('Pick a name, or type yours.', 'err'); return; }
      pick(v);
    });
    dlg.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => dlg.close()));
    dlg.addEventListener('close', () => {
      paintWho();
      if (picked) toast(`Editing as ${picked}`);
      resolve(picked);
    }, { once: true });
    if (!dlg.open) dlg.showModal();
  });
}

// See each other's (and Rob's) changes when coming back to the tab.
async function refresh() {
  if (document.querySelector('dialog[open]')) return;   // never yank a form out from under someone
  try { await load(); page(); } catch (e) { if (isInvalid(e)) showInvalid(); }
}

(async function init() {
  if (!token) { showInvalid(); return; }
  try { await load(); } catch (e) { if (isInvalid(e)) showInvalid(); else showLoadError(); return; }
  page();
  if (!editor) openWho();   // first visit; if dismissed, the first save asks again
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
})();
