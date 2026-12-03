# Freelance Client Tool — database

Schema `freelance` in the **Atium** Supabase project (`gtgzvwfhugtondybmfut`).
These files live **outside `site/`** on purpose — nothing sensitive ships to the
public web root.

## Apply order (Supabase SQL editor)

1. **`01_schema.sql`** — schema, owner allowlist, `is_owner()`, `next_number()`,
   all tables, totals views, RLS on every table, grants (authenticated only).
2. **`02_seed.sql`** — services lookup, empty settings row, and Rob's `owners`
   row (matched by the `robby.myers@gmail.com` login).
3. **Expose the schema:** Dashboard → **Settings → API → Exposed schemas** → add
   **`freelance`** → Save. (PostgREST won't serve the schema until this is set.)

Later migrations, in order: `03_hopper_social.sql`, `04_social_seed.sql`
(gitignored), `05_hopper_pin.sql`, `06_hopper_projects.sql`, `07_share.sql`.

### `07_share.sql` — shared client calendars

1. Run **`07_share.sql`** in the SQL editor.
2. **Expose the share schema:** Dashboard → **Integrations → Data API → Settings**
   → **Exposed schemas** → check **`freelance_share`** → Save. It only appears in
   the list once the migration has created it.
3. Under **Exposed functions**, make sure `get_calendar`, `save_entry`,
   `delete_entry`, `save_focus`, `save_idea` and `delete_idea` are on, and the
   internal helpers `_calendar_for` and `_range` are not.
4. Run **Verify shared calendars** below.

## Verify (the logged-out / non-owner access check)

Run these as an **unauthenticated** REST request (anon key). Every one should
return an error or an empty array — never data:

```bash
# URL + anon key are the publishable values already in site/freelance-client/db.js
curl "$URL/rest/v1/clients?select=*"   -H "apikey: $ANON" -H "Authorization: Bearer $ANON"
curl "$URL/rest/v1/invoices?select=*"  -H "apikey: $ANON" -H "Authorization: Bearer $ANON"
curl "$URL/rest/v1/settings?select=*"  -H "apikey: $ANON" -H "Authorization: Bearer $ANON"
```

A signed-in **non-owner** (e.g. Alyssa — she shares the Atium auth pool but is not
in `freelance.owners`) should likewise get nothing from every table.

Confirm the owner row landed:

```sql
select count(*) from freelance.owners;   -- expect 1
```

If it's 0, the email didn't match an `auth.users` row — sign in to the app once
with that email first, then re-run the owner insert in `02_seed.sql`.

## Verify shared calendars (after `07_share.sql`)

All with the **anon (publishable) key only**, no login. With the new
`sb_publishable_…` keys, send just the `apikey` header (no `Bearer`). The
`Accept-Profile` / `Content-Profile` header picks the schema.

```bash
URL=https://gtgzvwfhugtondybmfut.supabase.co
ANON=<publishable key from site/freelance-client/db.js>

# 1. The freelance tables stay closed to anon → error or []
for t in calendar_shares calendar_entries calendar_ideas; do
  curl -s "$URL/rest/v1/$t?select=*" -H "apikey: $ANON" -H "Accept-Profile: freelance"; echo
done

# 2. A made-up token → invalid_link
curl -s -X POST "$URL/rest/v1/rpc/get_calendar" -H "apikey: $ANON" \
  -H "Content-Profile: freelance_share" -H "Content-Type: application/json" \
  -d '{"p_token":"not-a-real-token"}'; echo

# 3. The real token (from the admin Share dialog) → only that calendar, and
#    client_name is the only client field
curl -s -X POST "$URL/rest/v1/rpc/get_calendar" -H "apikey: $ANON" \
  -H "Content-Profile: freelance_share" -H "Content-Type: application/json" \
  -d '{"p_token":"<TOKEN>"}'; echo

# 4. The real token + an entry id from a DIFFERENT calendar → error (not_found),
#    and that other entry is unchanged
curl -s -X POST "$URL/rest/v1/rpc/save_entry" -H "apikey: $ANON" \
  -H "Content-Profile: freelance_share" -H "Content-Type: application/json" \
  -d '{"p_token":"<TOKEN>","p_id":"<OTHER_CALENDAR_ENTRY_ID>","p_date":"<A DATE IN RANGE>","p_kind":"task","p_title":"x","p_detail":null,"p_editor":"test"}'; echo

# 5. After "Reset link" in the admin Share dialog, the OLD token → invalid_link
```

## Notes

- No grants to `anon` on schema `freelance`. RLS `owner_all` gates every table on
  `freelance.is_owner()`. The share page reaches one calendar only, through the
  `security definer` functions in schema `freelance_share` (see `07_share.sql`).
- Document numbers come from `freelance.next_number('quote'|'invoice')` — sequential
  per calendar year, atomic (a `counters` table), so two tabs can't collide.
- Invoice/quote **totals** come from the `*_totals` views (`security_invoker`), never
  stored columns. "Overdue" is computed client-side (`status = 'sent'` and
  `due_date < today`), never stored.
