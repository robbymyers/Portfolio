# Freelance Client Tool — Build Status

A private, single-user tool at **robbymyers.com/freelance-client** for Rob's
freelance business: clients, quotes, invoices, a task board (The Hopper), and a
social-content calendar. Clients never log in and never see the admin app. They
receive PDFs, and (since 2026-12) can edit one shared calendar through a private
link (see section 6).

_Last updated: 2026-12-02_

---

## 1. What it is

Plain **static HTML/CSS/JS, no framework, no build step** — same stack as the
rest of robbymyers.com. `supabase-js` is loaded as a pinned ES module from a CDN.
Deployed on Vercel from `site/`. Every page is `noindex` + carries an
`X-Robots-Tag: noindex, nofollow` header (`site/vercel.json`), and nothing is
linked from the public site.

Access is a Supabase Auth login gate + RLS. Logged out, pages show only a login
form and every query returns nothing.

---

## 2. Stack & architecture

| Layer | Choice |
|---|---|
| UI | Static HTML + vanilla JS (ES modules), one stylesheet |
| Backend | Supabase — **Atium** project (`gtgzvwfhugtondybmfut`), schema `freelance` |
| Auth | Supabase Auth (email/password). Owner allowlist (`freelance.owners`) |
| Hosting | Vercel (project `website`, root dir `site/`) |

**Files** (`site/freelance-client/`): `config.js` (Supabase URL + publishable
key), `db.js` (admin client + helpers), `util.js` (pure helpers, toast, theme;
no Supabase), `app.js` (shell, sidebar nav, auth gate; re-exports `util.js`),
`calendar-render.js` (calendar grid / list / print + shared-calendar
interactions, used by both the admin calendar and the share page), `styles.css`,
and one page per view (`index`, `clients`, `client`, `quote`, `invoice`,
`calendar`, `hopper`, `archive`, `social`, `settings`). The client share page
lives separately at `site/plan/` (`index.html` + `plan.js`).

**Applying SQL:** database writes and migrations through the Supabase connector
are blocked in the build sessions (read-only queries work, and are used for
verification), so migrations are written as files in `supabase/freelance/`
(outside `site/`) and **Rob runs them himself** in the Supabase SQL editor
(`pbcopy < file` → paste → Run). New tables in `freelance` serve automatically;
a new schema (like `freelance_share`) must be added under Exposed schemas.

---

## 3. Data model (schema `freelance`, RLS owner-only on every table)

- **`owners`** — allowlist (Rob's `auth.uid()`); `is_owner()` gates every policy.
- **`counters`** + `next_number('quote'|'invoice')` — atomic, per-year document
  numbers (`Q-2026-001` / `INV-2026-001`).
- **`settings`** — single row: business info, payment instructions, default
  terms / validity, footer.
- **`clients`** — name, business, email, phone, address, notes, status
  (prospect / active / past).
- **`services`** (seeded lookup) + **`engagements`** + **`engagement_services`**
  — multi-service packaging, retainer fields.
- **`quotes`** / **`quote_items`**, **`invoices`** / **`invoice_items`** — totals
  come from `*_totals` views (`security_invoker`); "overdue" is computed, never
  stored; `invoices.sentry_logged` drives the income-logging reminder.
- **`calendars`** + `calendar_post_types` / `calendar_entries` /
  `calendar_month_focus` / `calendar_notes` — per-client social calendars.
  `calendar_entries` and `calendar_month_focus` carry `updated_by` /
  `updated_at` (attribution; a trigger keeps `updated_at` current).
- **`calendar_ideas`** — dateless ideas per month (any month, including after the
  calendar's range), with `done`, `sort_order`, `updated_by`.
- **`calendar_shares`** — private share links: one active token per calendar,
  revoked links kept (`revoked_at`), `last_viewed_at`.
- **`hopper_tasks`** + **`hopper_subtasks`** — Rob's project board: status
  (unassigned / waiting_on_approval / needs_attention / ordered / completed),
  due_date, client_id, `sort_order`, `pinned_at`, `archived_at`, plus a
  per-project checklist.
- **`social_posts`** — Rob's own post pipeline: order, title, status (idea /
  drafting / ready / posted), post_date, platforms[], pillar, visual, notes,
  copy, conversations_started.

**Migrations** (`supabase/freelance/`): `01_schema.sql`, `02_seed.sql`,
`03_hopper_social.sql`, `04_social_seed.sql` _(gitignored — contains post copy)_,
`05_hopper_pin.sql`, `06_hopper_projects.sql`, `07_share.sql` (share links,
ideas, attribution, schema `freelance_share`), `08_tru_seed.sql` _(gitignored:
TRU Studio's notebook ideas)_.

---

## 4. Pages & features

**Navigation** — left sidebar on desktop, hamburger + drawer on mobile:
Dashboard · Clients · The Hopper · Social Calendar · Archive · Settings.
Light / dark theme toggle in the sidebar.

- **Dashboard** — outstanding / overdue invoices, quotes out, retainers' next
  bill, and paid-invoices-not-yet-logged-in-Sentry.
- **Clients** — searchable list; detail page shows engagements, quotes,
  invoices, calendars; inline add/edit.
- **Quotes / Invoices** — line-item builder, status buttons, convert-quote-to-
  invoice, mark-paid + Sentry reminder, **inline "+ New client"** (creates a
  prospect without leaving the page), and a clean **Print / Save PDF** view.
  Terms/Notes keep typed line breaks and get light formatting (short standalone
  lines after a blank line become bold headers; `**bold**` / `*italic*` inline).
- **Client calendars** — Calendar / List / Edit views, reference-matched month
  grid (color-coded post types, key moments, focus bar), computed post totals,
  duplicate-with-date-shift (copies ideas too, never the share link),
  Print/PDF, **Ideas** lists, **Share…** dialog. Save only writes what Rob
  changed, so it never erases a client's edits (see section 6).
- **The Hopper** — project board. Status dropdown + color stripe per row,
  per-project checklists with progress, due-soon / overdue flags, client
  assignment, drag-to-reorder, **pin-to-top**, hover **pin / delete**, and
  "Archive completed". **Archive** lists archived projects (restore or delete).
- **Social Calendar** — Rob's post pipeline. Calendar view (month grid, pillar-
  colored, prev/next) + Pipeline list (scheduled + backlog), status filters,
  drag a post to another day to reschedule, drag rows to reorder, full-copy
  detail/edit.
- **Settings** — business info, payment instructions, defaults.

**Cross-cutting**
- **Toasts** render inside the open modal (and move to the body on close) so
  validation / errors / "saved" confirmations are visible — fixing a class of
  "Save does nothing" bugs where feedback was hidden behind the top-layer dialog.
- All dialogs: X close + Cancel + a Save that runs via a direct click handler
  with try/catch, so failures surface instead of failing silently.

---

## 5. Open items / next up

- Touch drag-and-drop (reorder/reschedule) is desktop/mouse only; on mobile use
  the edit form fields.
- Per-month phase labels on client calendars (e.g. "Month 1 · Foundation") are
  not yet editable — currently shows "Month N".
- Share page: the "Who's editing?" names are fixed to TRU Studio's people
  (Daniel, Lanie) in `site/plan/plan.js`. Make them per-calendar when a second
  client starts sharing.

---

## 6. Shared client calendars (added 2026-12-02)

Spec: `freelance-client-share-spec.md`. First client: **TRU Studio** (Daniel,
owner; Lanie, social media manager).

**What it is.** A private link to one calendar: `robbymyers.com/plan/#k=<token>`.
Anyone holding it can view that calendar and edit it directly. No accounts,
passwords or sign-up. Rob creates, resets or turns off the link from the
calendar's **Share…** button. Bad or revoked links show only "This link isn't
active anymore. Ask Rob for a new one."

**Security model.**
- `anon` has **no** access to schema `freelance`. It gets `USAGE` on schema
  `freelance_share` only, plus `EXECUTE` on six `security definer` functions:
  `get_calendar`, `save_entry`, `delete_entry`, `save_focus`, `save_idea`,
  `delete_idea`. Each resolves the token first (internal `_calendar_for`, not
  callable by anon) and scopes every write to that calendar (`id` **and**
  `calendar_id`), with input limits enforced in SQL.
- The token lives in the URL **fragment**, which browsers never send to the
  server, so it stays out of Vercel logs and `Referer` headers. The page also
  sets `<meta name="referrer" content="no-referrer">`, `noindex`, and
  `X-Robots-Tag: noindex, nofollow` for `/plan/(.*)` (`site/vercel.json`).
- The share page never loads `db.js` / `app.js` (the admin client). It makes its
  own session-less client (`persistSession: false`).

**What clients can do.** Add / edit / delete day entries (Key Moment = `highlight`,
Note = `task`, Replace post = `override`), edit each month's focus bullets, and
add / edit / check off / delete Ideas (plus "Put on calendar", which creates a
Key Moment and checks the idea). Print / Save PDF. Every change records who made
it (`updated_by`), chosen in a "Who's editing?" prompt and remembered per
browser. Rob only: rhythm, calendar settings, duplicate/delete, the share link.

**Admin save no longer erases client edits.** Rhythm and overview notes are
still replaced wholesale (Rob-only). Entries and focus are diffed: update rows by
`id`, insert rows without one, delete only what Rob removed in this session, all
stamped `updated_by = 'Rob'`. Entries / focus / ideas re-fetch on entering Edit
and when the tab regains focus, but never over unsaved edits.

**Verified (2026-12-02).** Anon gets `permission denied for schema freelance` on
every table; a made-up token gets `invalid_link`; the internal helper isn't
callable. The refactored render module produces the same markup as the old
calendar code (grids, list view, print), checked side by side in Node against the
committed original. The share page's full edit flow was run in a browser against
a stand-in for the six functions (desktop + phone, light + dark).

**Rob's setup for TRU:** run `08_tru_seed.sql` (gitignored), then on the TRU
calendar click **Share… → Create share link**, and open the link in a private
window to check. Seed run 2026-12-02 (29 ideas); spellings confirmed. (The
seed and the share spec hold the client's own ideas, so they stay out of the
repo.)

**Fixed 2026-12-02: requests hung after switching tabs.** Supabase fires
`SIGNED_IN` on every return to the tab and waits for auth listeners while
holding its auth lock. `app.js` repainted from inside that listener, which asked
Supabase for the session and deadlocked the lock, so every later request on the
page hung (seen as Share stuck on "Loading…"; likely also behind earlier
"Save does nothing after a while" reports). The listener now returns at once,
defers its work, and only repaints when the signed-in user changes, so a tab
return also no longer re-renders the page over unsaved edits. Reproduced with
the pinned supabase-js in a browser (old pattern hangs, fixed pattern answers).
