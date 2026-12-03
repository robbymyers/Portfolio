// Calendar rendering + interactions, shared by the admin calendar
// (freelance-client/calendar.html) and the client share page (/plan/).
//
// Data-source agnostic. Pages pass a `model`:
//   { cal, clientName, postTypes, entries, monthFocus, notes, ideas }
// and, for anything editable, an `api` (Rob: direct table writes; clients:
// the token-checked freelance_share RPCs) with
//   saveEntry(e) / deleteEntry(id) / saveFocus(monthISO, bullets) /
//   saveIdea(i)  / deleteIdea(id)
// each resolving to the saved row.
//
// Render options (all off = the original admin markup, used for print):
//   by     attribution captions (updated_by)
//   days   click a day to add / edit / delete entries
//   focus  click the focus bar to edit it
//   ideas  "Ideas for {Month}" lists + "Later this year"
//   place  "Put on calendar" action on ideas
import { esc, fmtMonth, parseDate, toISO, toast } from './util.js';

export const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const ptClass = (i) => `fc-pt-${i % 5}`;
export const KINDS = [['highlight', 'Key Moment'], ['task', 'Note'], ['override', 'Replace post']];
const KIND_TONE = { highlight: 'accent', task: 'neutral', override: 'info' };
const kindLabel = (k) => (KINDS.find((x) => x[0] === k) || [k, k])[1];

const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/></svg>';
const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const ICON_CAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18M8 2v4M16 2v4M12 14v5M9.5 16.5h5"/></svg>';

// ---------------------------------------------------------------------------
// Model helpers
// ---------------------------------------------------------------------------
export function monthsOf(cal) {
  const d = parseDate(cal.start_month) || new Date();
  return Array.from({ length: cal.month_count || 1 }, (_, i) => new Date(d.getFullYear(), d.getMonth() + i, 1));
}
const postWeekdays = (M) => [...new Set(M.postTypes.map((p) => Number(p.weekday)))];
export function countMonth(M, m) {
  const wds = postWeekdays(M); if (!wds.length) return 0;
  const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(); let n = 0;
  for (let d = 1; d <= days; d++) if (wds.includes(new Date(m.getFullYear(), m.getMonth(), d).getDay())) n++;
  return n;
}
export const totalPosts = (M) => monthsOf(M.cal).reduce((s, m) => s + countMonth(M, m), 0);
export const rangeLabel = (cal) => { const ms = monthsOf(cal); return ms.length ? `${fmtMonth(ms[0])} – ${fmtMonth(ms[ms.length - 1])}` : ''; };

// First and last day of the plan, as YYYY-MM-DD (for date inputs).
export function rangeBounds(cal) {
  const ms = monthsOf(cal); const last = ms[ms.length - 1];
  return [toISO(ms[0]), toISO(new Date(last.getFullYear(), last.getMonth() + 1, 0))];
}

// The focus row for a month. If there are ever two, the newest wins
// (matches freelance_share.save_focus, which updates the newest).
export function focusFor(M, m) {
  const key = toISO(m).slice(0, 7);
  const rows = (M.monthFocus || []).filter((f) => (f.month || '').slice(0, 7) === key);
  if (rows.length < 2) return rows[0];
  return rows.slice().sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0];
}

function ideasFor(M, monthISO) {
  const key = monthISO.slice(0, 7);
  return (M.ideas || []).filter((i) => (i.month || '').slice(0, 7) === key)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || String(a.updated_at || '').localeCompare(String(b.updated_at || '')));
}

function indexMaps(M) {
  const ptByWd = {}; M.postTypes.forEach((p, i) => { (ptByWd[Number(p.weekday)] ||= []).push({ ...p, idx: i }); });
  const entriesByDate = {}; M.entries.forEach((e) => { (entriesByDate[e.date] ||= []).push(e); });
  return { ptByWd, entriesByDate };
}
function dayContent(y, mo, d, ptByWd, entriesByDate) {
  const iso = `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const wd = new Date(y, mo, d).getDay();
  const es = entriesByDate[iso] || [];
  const highlight = es.find((e) => e.kind === 'highlight');
  const override = es.find((e) => e.kind === 'override');
  const tasks = es.filter((e) => e.kind === 'task');
  const defaults = ptByWd[wd] || [];
  return { iso, wd, highlight, override, tasks, defaults };
}

export function upsert(arr, row) {
  const i = arr.findIndex((x) => x.id === row.id);
  if (i >= 0) arr[i] = { ...arr[i], ...row }; else arr.push(row);
}
function removeById(arr, id) {
  const i = arr.findIndex((x) => x.id === id);
  if (i >= 0) arr.splice(i, 1);
}

const byHTML = (row, o) => (o.by && row && row.updated_by ? `<span class="cal-by">${esc(row.updated_by)}</span>` : '');

// ---------------------------------------------------------------------------
// Month grid (on screen AND in print)
// ---------------------------------------------------------------------------
export function monthGridHTML(M, m, idx, o = {}) {
  const y = m.getFullYear(), mo = m.getMonth();
  const first = new Date(y, mo, 1).getDay();
  const days = new Date(y, mo + 1, 0).getDate();
  const { ptByWd, entriesByDate } = indexMaps(M);
  let cells = '';
  for (let i = 0; i < first; i++) cells += '<td class="out"></td>';
  for (let d = 1; d <= days; d++) {
    const { iso, highlight, override, tasks, defaults } = dayContent(y, mo, d, ptByWd, entriesByDate);
    let inner = `<div class="daynum">${d}</div>`;
    if (highlight) {
      inner += `<span class="cal-post fc-pt-key"><b>${esc(highlight.title)}</b>${highlight.detail ? `<span class="sub">${esc(highlight.detail)}</span>` : ''}${byHTML(highlight, o)}</span>`;
    } else if (override) {
      const wdPt = defaults[0];
      inner += `<span class="cal-post ${wdPt ? ptClass(wdPt.idx) : 'fc-pt-key'}"><b>${esc(override.title)}</b>${override.detail ? `<span class="sub">${esc(override.detail)}</span>` : ''}${byHTML(override, o)}</span>`;
    } else {
      defaults.forEach((p) => { inner += `<span class="cal-post ${ptClass(p.idx)}">${esc(p.label)}</span>`; });
    }
    tasks.forEach((t) => { inner += `<span class="cal-entry">• ${esc(t.title)}${t.detail ? ' — ' + esc(t.detail) : ''}${byHTML(t, o)}</span>`; });
    if (o.days) {
      const label = new Date(y, mo, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
      cells += `<td class="cal-day" data-day="${iso}" role="button" tabindex="0" aria-label="${esc(label)}">${inner}</td>`;
    } else {
      cells += `<td>${inner}</td>`;
    }
    if ((first + d) % 7 === 0) cells += '</tr><tr>';
  }
  const legend = M.postTypes.map((p, i) => `<span class="lg"><span class="sw ${ptClass(i)}"></span>${WD[p.weekday]} · ${esc(p.label)}</span>`).join('')
    + (M.entries.some((e) => e.kind === 'highlight') ? `<span class="lg"><span class="sw fc-pt-key"></span>Key Moment</span>` : '');
  return `<div class="cal-month-page">
          <div class="cal-month-head">
            <div><h2>${fmtMonth(m)}</h2><div class="cal-sub">Month ${idx}</div></div>
            <div class="cal-month-meta">${esc(M.clientName)} · ${esc(M.cal.title) || 'Posting Plan'}<br>${rangeLabel(M.cal)}</div>
          </div>
          <div class="cal-legend">${legend}</div>
          <div class="cal-wrap"><table class="cal-grid"><thead><tr>${WD.map((w) => `<th>${w}</th>`).join('')}</tr></thead><tbody><tr>${cells}</tr></tbody></table></div>
          ${focusHTML(M, m, o)}
          ${o.ideas ? ideasBoxHTML(M, toISO(m), `Ideas for ${fmtMonth(m).split(' ')[0]}`, o) : ''}
        </div>`;
}

function focusHTML(M, m, o) {
  const f = focusFor(M, m);
  const bullets = f ? (f.bullets || []) : [];
  const cols = bullets.map((b) => `<div>${esc(b)}</div>`).join('');
  if (o.focus) {
    const iso = toISO(m);
    const body = bullets.length ? cols : `<div class="fc-muted">Add this month's focus</div>`;
    return `<div class="cal-focus-bar cal-focus-edit" data-focus="${iso}" role="button" tabindex="0" aria-label="Edit ${esc(fmtMonth(m))} focus"><div><b>This month's focus</b>${bullets.length ? byHTML(f, o) : ''}</div><div class="cal-focus-cols">${body}</div></div>`;
  }
  if (!bullets.length) return '';
  const by = byHTML(f, o);
  return by
    ? `<div class="cal-focus-bar"><div><b>This month's focus</b>${by}</div><div class="cal-focus-cols">${cols}</div></div>`
    : `<div class="cal-focus-bar"><b>This month's focus</b><div class="cal-focus-cols">${cols}</div></div>`;
}

function ideaRowHTML(i, o) {
  return `<div class="hop-check cal-idea${i.done ? ' is-done' : ''}" data-idea="${esc(i.id)}">
    <input type="checkbox" class="cal-idea-done" ${i.done ? 'checked' : ''} aria-label="Mark as handled" />
    <span>${esc(i.text)}${byHTML(i, o)}</span>
    <div class="cal-idea-actions">
      ${o.place ? `<button type="button" class="hop-ico" data-idea-place title="Put on calendar" aria-label="Put on calendar">${ICON_CAL}</button>` : ''}
      <button type="button" class="hop-ico" data-idea-edit title="Edit" aria-label="Edit idea">${ICON_EDIT}</button>
      <button type="button" class="hop-ico hop-ico--del" data-idea-del title="Delete" aria-label="Delete idea">${ICON_TRASH}</button>
    </div>
  </div>`;
}

function ideasBoxHTML(M, monthISO, label, o) {
  const rows = ideasFor(M, monthISO).map((i) => ideaRowHTML(i, o)).join('');
  return `<div class="cal-focus-bar cal-ideas">
    <b>${esc(label)}</b>
    <div class="hop-checklist">
      ${rows || '<div class="hop-check-empty">No ideas yet.</div>'}
      <div class="cal-idea-add"><button type="button" class="fc-btn fc-btn--ghost fc-btn--sm" data-idea-add="${monthISO}">+ Add idea</button></div>
    </div>
  </div>`;
}

// Months after the plan's range, grouped, plus "add for any month".
function laterHTML(M, o) {
  const ms = monthsOf(M.cal); const last = ms[ms.length - 1];
  const endKey = toISO(new Date(last.getFullYear(), last.getMonth() + 1, 1)).slice(0, 7);
  const keys = [...new Set((M.ideas || []).map((i) => (i.month || '').slice(0, 7)).filter((k) => k && k >= endKey))].sort();
  const groups = keys.map((k) => ideasBoxHTML(M, `${k}-01`, `Ideas for ${fmtMonth(`${k}-01`)}`, o)).join('');
  return `<div class="cal-month-page cal-later">
    <div class="cal-month-head"><div><h2>Later this year</h2><div class="cal-sub">Ideas for after this plan</div></div></div>
    ${groups || '<p class="fc-muted">No ideas for later months yet.</p>'}
    <div class="cal-idea-add"><button type="button" class="fc-btn fc-btn--ghost fc-btn--sm" data-idea-add-any>+ Add an idea for another month</button></div>
  </div>`;
}

export function boardHTML(M, o = {}) {
  return monthsOf(M.cal).map((m, i) => monthGridHTML(M, m, i + 1, o)).join('') + (o.ideas ? laterHTML(M, o) : '');
}

// ---------------------------------------------------------------------------
// List view (admin, mobile default)
// ---------------------------------------------------------------------------
export function listHTML(M) {
  const { ptByWd, entriesByDate } = indexMaps(M);
  return monthsOf(M.cal).map((m) => {
    const y = m.getFullYear(), mo = m.getMonth(), days = new Date(y, mo + 1, 0).getDate();
    let rows = '';
    for (let d = 1; d <= days; d++) {
      const { highlight, override, tasks, defaults } = dayContent(y, mo, d, ptByWd, entriesByDate);
      if (!highlight && !override && !defaults.length && !tasks.length) continue;
      let body = '';
      if (highlight) body += `<span class="chip fc-pt-key"><b>${esc(highlight.title)}</b>${highlight.detail ? ` <span class="sub">${esc(highlight.detail)}</span>` : ''}</span>`;
      else if (override) { const wdPt = defaults[0]; body += `<span class="chip ${wdPt ? ptClass(wdPt.idx) : 'fc-pt-key'}"><b>${esc(override.title)}</b></span>`; }
      else defaults.forEach((p) => { body += `<span class="chip ${ptClass(p.idx)}">${esc(p.label)}</span>`; });
      tasks.forEach((t) => { body += `<div class="task">• ${esc(t.title)}${t.detail ? ' — ' + esc(t.detail) : ''}</div>`; });
      const dateLabel = new Date(y, mo, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
      rows += `<div class="cal-list-row"><div class="cal-list-date">${dateLabel}</div><div class="cal-list-body">${body}</div></div>`;
    }
    return `<div class="cal-list-month"><h3>${fmtMonth(m)}</h3>${rows || '<p class="fc-muted">No posts.</p>'}</div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Print: cover (overview) + every month grid, original markup
// ---------------------------------------------------------------------------
export function overviewHTML(M) {
  const { cal } = M;
  const highlights = M.entries.filter((e) => e.kind === 'highlight').sort((a, b) => a.date.localeCompare(b.date));
  return `<div class="doc" style="max-width:860px">
          <h1 style="font-size:28px;text-transform:uppercase;margin:0">${esc(cal.title) || 'Content Calendar'}</h1>
          <p class="fc-muted">${esc(cal.subtitle) || ''}</p>
          <p class="fc-muted">${esc(M.clientName)}${cal.platform ? ' · ' + esc(cal.platform) : ''} · ${rangeLabel(cal)}</p>
          <div class="fc-grid fc-grid--3" style="margin:16px 0">
            ${M.postTypes.map((p, i) => `<div class="pt-card"><span class="cal-post ${ptClass(i)}" style="display:inline-block">${WD[p.weekday]} · ${esc(p.label)}</span><div class="pt-desc" style="margin-top:8px">${esc(p.description)}</div></div>`).join('')}
          </div>
          ${highlights.length ? `<h3>Key Moments</h3><ul>${highlights.map((h) => `<li><b>${esc(h.title)}</b> — ${parseDate(h.date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}${h.detail ? ' · ' + esc(h.detail) : ''}</li>`).join('')}</ul>` : ''}
          ${M.notes.map((n) => `<div class="pt-card" style="margin-top:10px"><div class="pt-label">${esc(n.heading)}</div>${(n.rows || []).map((r) => `<div class="pt-desc"><b>${esc(r.label)}</b> ${esc(r.text)}</div>`).join('')}</div>`).join('')}
          <div class="doc-total" style="margin-top:18px">${totalPosts(M)} posts total <span>${monthsOf(cal).map((m) => `${fmtMonth(m).split(' ')[0].slice(0, 3)}: ${countMonth(M, m)}`).join(' · ')}</span></div>
          ${cal.footer_note ? `<p class="fc-muted" style="margin-top:12px">${esc(cal.footer_note)}</p>` : ''}
        </div>`;
}
export function printHTML(M) { return overviewHTML(M) + monthsOf(M.cal).map((m, i) => monthGridHTML(M, m, i + 1)).join(''); }

// ---------------------------------------------------------------------------
// Interactions
// ctx = { model, api, can: { days, focus, ideas, place }, dialog, rerender,
//         onStale?, onInvalid? }
// ---------------------------------------------------------------------------
const MSG = {
  title_required: 'Add a title.',
  title_too_long: 'That title is too long (120 characters max).',
  detail_too_long: 'That detail is too long (1,000 characters max).',
  text_required: 'Write the idea first.',
  text_too_long: 'That idea is too long (1,000 characters max).',
  date_required: 'Pick a date.',
  date_out_of_range: "That date isn't inside this plan.",
  month_required: 'Pick a month.',
  month_out_of_range: "That month isn't inside this plan.",
  too_many_bullets: 'Up to 12 focus bullets per month.',
  bullet_too_long: 'One of the bullets is too long (1,000 characters max).',
  invalid_kind: 'Pick a type.',
  editor_too_long: 'That name is too long.',
  not_found: 'Someone else changed or removed that. Refreshing.',
  invalid_link: "This link isn't active anymore.",
};
export const errText = (e) => MSG[e && e.message] || (e && e.message) || 'Something went wrong. Try again.';

function handleErr(ctx, err) {
  if (err && (err.code === '28000' || err.message === 'invalid_link') && ctx.onInvalid) { ctx.onInvalid(); return; }
  toast(errText(err), 'err');
  if (err && (err.code === 'P0002' || err.message === 'not_found') && ctx.onStale) ctx.onStale();
}

function show(ctx, html) {
  const d = ctx.dialog;
  d.innerHTML = html;
  if (!d.open) d.showModal();
  d.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => d.close()));
  return d;
}

// Run a save: disable the button while it's in flight, re-enable on error.
async function busy(btn, label, fn) {
  const was = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  try { await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = was; } }
}

export function attachBoard(root, ctx) {
  const can = ctx.can || {};
  const ideaById = (id) => (ctx.model.ideas || []).find((i) => i.id === id);

  root.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('.cal-idea-done')) return;               // handled by 'change'
    const row = t.closest('[data-idea]');
    if (row) {
      if (!can.ideas) return;
      const idea = ideaById(row.dataset.idea); if (!idea) return;
      if (t.closest('[data-idea-edit]')) openIdeaDialog(ctx, idea);
      else if (t.closest('[data-idea-del]')) confirmDeleteIdea(ctx, idea);
      else if (t.closest('[data-idea-place]') && can.place) openEntryForm(ctx, { prefill: { kind: 'highlight', title: idea.text.slice(0, 120), detail: '' }, idea });
      return;
    }
    const add = t.closest('[data-idea-add]');
    if (add) { if (can.ideas) openIdeaDialog(ctx, null, add.dataset.ideaAdd); return; }
    if (t.closest('[data-idea-add-any]')) { if (can.ideas) openIdeaDialog(ctx, null, null); return; }
    const focus = t.closest('[data-focus]');
    if (focus) { if (can.focus) openFocusDialog(ctx, focus.dataset.focus); return; }
    const day = t.closest('[data-day]');
    if (day && can.days) openDayDialog(ctx, day.dataset.day);
  });

  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest('[data-day],[data-focus]');
    if (!el || el !== e.target) return;                    // only the focused cell itself
    e.preventDefault(); el.click();
  });

  root.addEventListener('change', async (e) => {
    const cb = e.target.closest('.cal-idea-done');
    if (!cb || !can.ideas) return;
    const idea = ideaById(cb.closest('[data-idea]').dataset.idea); if (!idea) return;
    const prev = idea.done;
    idea.done = cb.checked; ctx.rerender();
    try {
      upsert(ctx.model.ideas, await ctx.api.saveIdea({ ...idea, done: cb.checked }));
      ctx.rerender();
    } catch (err) { idea.done = prev; ctx.rerender(); handleErr(ctx, err); }
  });
}

// ---- Day: list that day's entries, with Add / Edit / Delete ----
function dayItemHTML(e) {
  return `<div class="cal-day-item">
    <div>
      <span class="fc-status fc-status--${KIND_TONE[e.kind] || 'neutral'}">${kindLabel(e.kind)}</span>
      <div style="margin-top:6px"><b>${esc(e.title)}</b></div>
      ${e.detail ? `<div class="fc-muted" style="white-space:pre-wrap">${esc(e.detail)}</div>` : ''}
      ${e.updated_by ? `<span class="cal-by">${esc(e.updated_by)}</span>` : ''}
    </div>
    <div class="cal-day-item-actions">
      <button type="button" class="fc-btn fc-btn--ghost fc-btn--sm" data-edit="${esc(e.id)}">Edit</button>
      <button type="button" class="fc-btn fc-btn--ghost fc-btn--sm" data-del="${esc(e.id)}">Delete</button>
    </div>
  </div>`;
}

export function openDayDialog(ctx, iso) {
  const M = ctx.model;
  const date = parseDate(iso);
  const label = date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const order = { highlight: 0, override: 1, task: 2 };
  const items = M.entries.filter((e) => e.date === iso).sort((a, b) => (order[a.kind] ?? 3) - (order[b.kind] ?? 3));
  const sched = M.postTypes.filter((p) => Number(p.weekday) === date.getDay());
  const d = show(ctx, `<div class="fc-dialog-body">
    <button type="button" class="fc-dialog-x" data-x aria-label="Close">&times;</button>
    <h2 style="margin:0 0 6px">${label}</h2>
    ${sched.length ? `<p class="fc-muted" style="margin:0 0 10px">Scheduled post: ${sched.map((p) => esc(p.label)).join(', ')}</p>` : ''}
    <div class="cal-day-list">${items.length ? items.map(dayItemHTML).join('') : '<p class="fc-muted">Nothing added to this day yet.</p>'}</div>
    <div class="fc-row" style="margin-top:14px">
      <button type="button" class="fc-btn fc-btn--ghost" data-x>Close</button>
      <button type="button" class="fc-btn fc-btn--primary" data-add>+ Add</button>
    </div>
  </div>`);
  d.querySelector('[data-add]').addEventListener('click', () => openEntryForm(ctx, { iso }));
  d.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    const entry = M.entries.find((x) => x.id === b.dataset.edit); if (entry) openEntryForm(ctx, { iso, entry });
  }));
  d.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    const entry = M.entries.find((x) => x.id === b.dataset.del); if (entry) confirmDeleteEntry(ctx, iso, entry);
  }));
}

const KIND_HINT = {
  highlight: 'Shows as a Key Moment on this day, in place of the scheduled post.',
  task: 'A note under the day. The scheduled post still shows.',
  override: 'Replaces the scheduled post for this day.',
};

// Add or edit one entry. With no `iso`, the form asks for a date (Put on calendar).
export function openEntryForm(ctx, { iso = null, entry = null, prefill = null, idea = null } = {}) {
  const M = ctx.model;
  const v = entry || prefill || { kind: 'task', title: '', detail: '' };
  const [min, max] = rangeBounds(M.cal);
  const heading = entry ? 'Edit' : (iso ? `Add to ${parseDate(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}` : 'Put on calendar');
  const d = show(ctx, `<div class="fc-dialog-body">
    <button type="button" class="fc-dialog-x" data-x aria-label="Close">&times;</button>
    <h2 style="margin:0 0 14px">${heading}</h2>
    ${iso ? '' : `<label class="fc-field"><span>Date *</span><input type="date" id="ef-date" min="${min}" max="${max}" /></label>`}
    <label class="fc-field"><span>Type</span><select id="ef-kind">${KINDS.map(([k, l]) => `<option value="${k}" ${v.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="fc-muted" id="ef-hint" style="margin:-6px 0 12px;font-size:13px"></p>
    <label class="fc-field"><span>Title *</span><input id="ef-title" maxlength="120" value="${esc(v.title)}" /></label>
    <label class="fc-field"><span>Detail</span><textarea id="ef-detail" maxlength="1000">${esc(v.detail)}</textarea></label>
    <div class="fc-row" style="margin-top:6px">
      <button type="button" class="fc-btn fc-btn--ghost" data-cancel>Cancel</button>
      <button type="button" class="fc-btn fc-btn--primary" data-save>Save</button>
    </div>
  </div>`);
  const kindSel = d.querySelector('#ef-kind');
  const hint = () => { d.querySelector('#ef-hint').textContent = KIND_HINT[kindSel.value] || ''; };
  kindSel.addEventListener('change', hint); hint();
  d.querySelector('[data-cancel]').addEventListener('click', () => (iso ? openDayDialog(ctx, iso) : d.close()));
  const save = d.querySelector('[data-save]');
  save.addEventListener('click', () => {
    const title = d.querySelector('#ef-title').value.trim();
    const detail = d.querySelector('#ef-detail').value.trim();
    const date = iso || (d.querySelector('#ef-date') || {}).value;
    if (!date) { toast('Pick a date.', 'err'); d.querySelector('#ef-date').focus(); return; }
    if (!title) { toast('Add a title.', 'err'); d.querySelector('#ef-title').focus(); return; }
    busy(save, 'Saving…', async () => {
      try {
        const row = await ctx.api.saveEntry({ id: entry ? entry.id : null, date, kind: kindSel.value, title, detail: detail || null });
        upsert(M.entries, row);
        if (idea) upsert(M.ideas, await ctx.api.saveIdea({ ...idea, done: true }));
        ctx.rerender();
        if (iso) { openDayDialog(ctx, iso); toast('Saved'); }
        else { d.close(); toast(idea ? 'Added to the calendar' : 'Saved'); }
      } catch (err) { handleErr(ctx, err); }
    });
  });
  (iso ? d.querySelector('#ef-title') : d.querySelector('#ef-date')).focus();
}

function confirmDeleteEntry(ctx, iso, entry) {
  const d = show(ctx, `<div class="fc-dialog-body">
    <h2 style="margin:0 0 8px">Delete this?</h2>
    <p style="margin:0 0 14px">“${esc(entry.title)}” will be removed from the calendar for everyone.</p>
    <div class="fc-row"><button type="button" class="fc-btn fc-btn--ghost" data-cancel>Cancel</button><button type="button" class="fc-btn fc-btn--danger" data-yes>Delete</button></div>
  </div>`);
  d.querySelector('[data-cancel]').addEventListener('click', () => openDayDialog(ctx, iso));
  const yes = d.querySelector('[data-yes]');
  yes.addEventListener('click', () => busy(yes, 'Deleting…', async () => {
    try {
      await ctx.api.deleteEntry(entry.id);
      removeById(ctx.model.entries, entry.id);
      ctx.rerender(); openDayDialog(ctx, iso); toast('Deleted');
    } catch (err) { handleErr(ctx, err); }
  }));
}

// ---- Focus bullets for one month ----
export function openFocusDialog(ctx, monthISO) {
  const m = parseDate(monthISO);
  const f = focusFor(ctx.model, m);
  const d = show(ctx, `<div class="fc-dialog-body">
    <button type="button" class="fc-dialog-x" data-x aria-label="Close">&times;</button>
    <h2 style="margin:0 0 14px">${esc(fmtMonth(m))} focus</h2>
    <label class="fc-field"><span>One bullet per line (up to 12)</span><textarea id="ff-text" rows="6">${esc(((f && f.bullets) || []).join('\n'))}</textarea></label>
    <div class="fc-row" style="margin-top:6px">
      <button type="button" class="fc-btn fc-btn--ghost" data-x>Cancel</button>
      <button type="button" class="fc-btn fc-btn--primary" data-save>Save</button>
    </div>
  </div>`);
  const save = d.querySelector('[data-save]');
  save.addEventListener('click', () => {
    const bullets = d.querySelector('#ff-text').value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (bullets.length > 12) { toast(MSG.too_many_bullets, 'err'); return; }
    busy(save, 'Saving…', async () => {
      try {
        upsert(ctx.model.monthFocus, await ctx.api.saveFocus(monthISO, bullets));
        ctx.rerender(); d.close(); toast('Focus saved');
      } catch (err) { handleErr(ctx, err); }
    });
  });
  d.querySelector('#ff-text').focus();
}

// ---- Ideas ----
function nextSort(M, monthISO, exceptId) {
  const same = (M.ideas || []).filter((i) => (i.month || '').slice(0, 7) === monthISO.slice(0, 7) && i.id !== exceptId);
  return same.reduce((mx, i) => Math.max(mx, i.sort_order || 0), -1) + 1;
}
function monthAfterPlan(cal) {
  const ms = monthsOf(cal); const last = ms[ms.length - 1];
  return toISO(new Date(last.getFullYear(), last.getMonth() + 1, 1));
}

export function openIdeaDialog(ctx, idea, monthISO) {
  const M = ctx.model;
  const start = (idea ? idea.month : (monthISO || monthAfterPlan(M.cal))).slice(0, 7);
  const d = show(ctx, `<div class="fc-dialog-body">
    <button type="button" class="fc-dialog-x" data-x aria-label="Close">&times;</button>
    <h2 style="margin:0 0 14px">${idea ? 'Edit idea' : 'New idea'}</h2>
    <label class="fc-field"><span>Month</span><input type="month" id="if-month" value="${start}" /></label>
    <label class="fc-field"><span>Idea *</span><textarea id="if-text" maxlength="1000">${esc(idea ? idea.text : '')}</textarea></label>
    <div class="fc-row" style="margin-top:6px">
      <button type="button" class="fc-btn fc-btn--ghost" data-x>Cancel</button>
      <button type="button" class="fc-btn fc-btn--primary" data-save>Save</button>
    </div>
  </div>`);
  const save = d.querySelector('[data-save]');
  save.addEventListener('click', () => {
    const text = d.querySelector('#if-text').value.trim();
    const mv = d.querySelector('#if-month').value;
    if (!mv) { toast(MSG.month_required, 'err'); return; }
    if (!text) { toast(MSG.text_required, 'err'); d.querySelector('#if-text').focus(); return; }
    const month = `${mv}-01`;
    const moved = !idea || (idea.month || '').slice(0, 7) !== mv;
    const sort_order = moved ? nextSort(M, month, idea && idea.id) : idea.sort_order;
    busy(save, 'Saving…', async () => {
      try {
        upsert(M.ideas, await ctx.api.saveIdea({ id: idea ? idea.id : null, month, text, done: idea ? !!idea.done : false, sort_order }));
        ctx.rerender(); d.close(); toast(idea ? 'Idea saved' : 'Idea added');
      } catch (err) { handleErr(ctx, err); }
    });
  });
  d.querySelector('#if-text').focus();
}

function confirmDeleteIdea(ctx, idea) {
  const d = show(ctx, `<div class="fc-dialog-body">
    <h2 style="margin:0 0 8px">Delete this idea?</h2>
    <p style="margin:0 0 14px">“${esc(idea.text)}” will be removed for everyone.</p>
    <div class="fc-row"><button type="button" class="fc-btn fc-btn--ghost" data-x>Cancel</button><button type="button" class="fc-btn fc-btn--danger" data-yes>Delete</button></div>
  </div>`);
  const yes = d.querySelector('[data-yes]');
  yes.addEventListener('click', () => busy(yes, 'Deleting…', async () => {
    try {
      await ctx.api.deleteIdea(idea.id);
      removeById(ctx.model.ideas, idea.id);
      ctx.rerender(); d.close(); toast('Idea deleted');
    } catch (err) { handleErr(ctx, err); }
  }));
}
