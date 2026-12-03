-- ============================================================================
-- Freelance Client Tool — shared client calendars (private share links)
-- Spec: freelance-client-share-spec.md. Run after 06_hopper_projects.sql.
--
-- AFTER RUNNING (required; the share page cannot reach the functions until then):
--   1. Dashboard → Integrations → Data API → Settings → Exposed schemas →
--      check "freelance_share" → Save. (It only appears in the list once this
--      migration has created it.)
--   2. Under "Exposed functions", make sure these are turned ON:
--        get_calendar, save_entry, delete_entry, save_focus, save_idea, delete_idea
--      and that the internal helpers _calendar_for and _range are NOT exposed.
--   3. Run the checks in supabase/freelance/README.md → "Verify shared calendars".
--
-- Security model
--   - anon gets USAGE on schema freelance_share only, plus EXECUTE on the six
--     functions above. anon never gets anything on schema freelance.
--   - Every function is SECURITY DEFINER with an empty search_path, resolves the
--     token first, and scopes every read and write to that one calendar.
--   - Updates and deletes always match id AND the token's calendar_id, so a
--     guessed id from another calendar changes nothing.
--
-- Safe to re-run: every statement is idempotent.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. New tables (schema freelance, owner-only RLS like every other table)
-- ---------------------------------------------------------------------------

-- One active share link per calendar. Old links keep revoked_at for history.
create table if not exists freelance.calendar_shares (
  id             uuid primary key default gen_random_uuid(),
  calendar_id    uuid not null references freelance.calendars (id) on delete cascade,
  token          text not null unique
                 default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  created_at     timestamptz not null default now(),
  revoked_at     timestamptz,
  last_viewed_at timestamptz
);
create unique index if not exists calendar_shares_one_active
  on freelance.calendar_shares (calendar_id) where revoked_at is null;

-- Dateless ideas per month (the client's notebook format). Any month, even
-- beyond the calendar's range, so it doubles as the year-ahead list.
create table if not exists freelance.calendar_ideas (
  id          uuid primary key default gen_random_uuid(),
  calendar_id uuid not null references freelance.calendars (id) on delete cascade,
  month       date not null,                   -- first of the month
  text        text not null,
  done        boolean not null default false,  -- "placed on the calendar" / handled
  sort_order  int not null default 0,
  updated_by  text,
  updated_at  timestamptz not null default now()
);
create index if not exists calendar_ideas_cal_idx on freelance.calendar_ideas (calendar_id, month);


-- ---------------------------------------------------------------------------
-- 2. Attribution columns on existing tables
-- ---------------------------------------------------------------------------
alter table freelance.calendar_entries
  add column if not exists updated_by text,                          -- 'Rob' | 'Daniel' | 'Lanie' | free text
  add column if not exists updated_at timestamptz not null default now();
alter table freelance.calendar_month_focus
  add column if not exists updated_by text,
  add column if not exists updated_at timestamptz not null default now();

-- Keep updated_at honest for every write, including Rob's direct table writes
-- from the admin app (the share functions also set it explicitly).
create or replace function freelance.touch_updated_at() returns trigger
  language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists touch_updated_at on freelance.calendar_entries;
create trigger touch_updated_at before insert or update on freelance.calendar_entries
  for each row execute function freelance.touch_updated_at();

drop trigger if exists touch_updated_at on freelance.calendar_month_focus;
create trigger touch_updated_at before insert or update on freelance.calendar_month_focus
  for each row execute function freelance.touch_updated_at();

drop trigger if exists touch_updated_at on freelance.calendar_ideas;
create trigger touch_updated_at before insert or update on freelance.calendar_ideas
  for each row execute function freelance.touch_updated_at();


-- ---------------------------------------------------------------------------
-- 3. RLS + grants for the new tables (owner only; never anon)
-- ---------------------------------------------------------------------------
alter table freelance.calendar_shares enable row level security;
alter table freelance.calendar_ideas  enable row level security;

drop policy if exists owner_all on freelance.calendar_shares;
create policy owner_all on freelance.calendar_shares for all to authenticated
  using (freelance.is_owner()) with check (freelance.is_owner());

drop policy if exists owner_all on freelance.calendar_ideas;
create policy owner_all on freelance.calendar_ideas for all to authenticated
  using (freelance.is_owner()) with check (freelance.is_owner());

grant all on freelance.calendar_shares, freelance.calendar_ideas to authenticated;

-- "Automatically expose new tables" is on for this project, which gives API
-- roles default access to new tables. Take it back from anon explicitly, even
-- though RLS (and the missing schema USAGE) would already block it.
revoke all on freelance.calendar_shares, freelance.calendar_ideas from anon;

-- Trigger functions can't be called directly, but keep them off the API anyway.
revoke execute on function freelance.touch_updated_at() from public, anon;


-- ---------------------------------------------------------------------------
-- 4. Share functions — their own schema, so anon only ever touches this one
-- ---------------------------------------------------------------------------
create schema if not exists freelance_share;
revoke all on schema freelance_share from public;
grant usage on schema freelance_share to anon, authenticated;

-- Functions are executable by PUBLIC by default. Turn that off for anything
-- created in this schema from now on; the six public ones are granted below.
alter default privileges in schema freelance_share revoke execute on functions from public;


-- Internal: resolve a token to its calendar, or fail. NOT granted to anon.
create or replace function freelance_share._calendar_for(p_token text) returns uuid
  language plpgsql stable security definer set search_path = '' as $$
declare
  v_cal uuid;
begin
  if p_token is null or p_token = '' or length(p_token) > 200 then
    raise exception 'invalid_link' using errcode = '28000';
  end if;
  select s.calendar_id into v_cal
    from freelance.calendar_shares s
   where s.token = p_token
     and s.revoked_at is null;
  if v_cal is null then
    raise exception 'invalid_link' using errcode = '28000';
  end if;
  return v_cal;
end $$;

-- Internal: the calendar's month range, [range_start, range_end). NOT granted to anon.
create or replace function freelance_share._range(p_cal uuid, out range_start date, out range_end date)
  language plpgsql stable security definer set search_path = '' as $$
begin
  select date_trunc('month', c.start_month)::date,
         (date_trunc('month', c.start_month)
           + make_interval(months => greatest(coalesce(c.month_count, 1), 1)))::date
    into range_start, range_end
    from freelance.calendars c
   where c.id = p_cal;
  if range_start is null then
    raise exception 'calendar_not_configured' using errcode = '22023';
  end if;
end $$;


-- get_calendar: everything the share page needs, for this one calendar only.
-- client_name is the only client field returned (no email, phone, address, notes).
create or replace function freelance_share.get_calendar(p_token text) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  v_cal uuid := freelance_share._calendar_for(p_token);
  v_out jsonb;
begin
  update freelance.calendar_shares
     set last_viewed_at = now()
   where token = p_token
     and revoked_at is null;

  select jsonb_build_object(
           'calendar', jsonb_build_object(
               'id', c.id, 'title', c.title, 'platform', c.platform, 'subtitle', c.subtitle,
               'start_month', c.start_month, 'month_count', c.month_count, 'footer_note', c.footer_note),
           'client_name', coalesce(nullif(cl.business_name, ''), cl.name),
           'post_types', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', p.id, 'weekday', p.weekday, 'label', p.label,
                        'description', p.description, 'sort_order', p.sort_order)
                      order by p.sort_order, p.weekday)
                 from freelance.calendar_post_types p
                where p.calendar_id = c.id), '[]'::jsonb),
           'entries', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', e.id, 'date', e.date, 'kind', e.kind, 'title', e.title,
                        'detail', e.detail, 'updated_by', e.updated_by, 'updated_at', e.updated_at)
                      order by e.date, e.updated_at)
                 from freelance.calendar_entries e
                where e.calendar_id = c.id), '[]'::jsonb),
           'month_focus', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', f.id, 'month', f.month, 'bullets', f.bullets,
                        'updated_by', f.updated_by, 'updated_at', f.updated_at)
                      order by f.month)
                 from freelance.calendar_month_focus f
                where f.calendar_id = c.id), '[]'::jsonb),
           'notes', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', n.id, 'heading', n.heading, 'rows', n.rows, 'sort_order', n.sort_order)
                      order by n.sort_order)
                 from freelance.calendar_notes n
                where n.calendar_id = c.id), '[]'::jsonb),
           'ideas', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', i.id, 'month', i.month, 'text', i."text", 'done', i.done,
                        'sort_order', i.sort_order, 'updated_by', i.updated_by, 'updated_at', i.updated_at)
                      order by i.month, i.sort_order, i.updated_at)
                 from freelance.calendar_ideas i
                where i.calendar_id = c.id), '[]'::jsonb)
         )
    into v_out
    from freelance.calendars c
    join freelance.clients cl on cl.id = c.client_id
   where c.id = v_cal;

  return v_out;
end $$;


-- save_entry: insert when p_id is null, otherwise update — scoped to this calendar.
create or replace function freelance_share.save_entry(
  p_token text, p_id uuid, p_date date, p_kind text, p_title text, p_detail text, p_editor text
) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  v_cal    uuid := freelance_share._calendar_for(p_token);
  v_start  date;
  v_end    date;
  v_title  text := nullif(btrim(p_title), '');
  v_detail text := nullif(btrim(p_detail), '');
  v_editor text := nullif(btrim(p_editor), '');
  v_row    freelance.calendar_entries;
begin
  if p_kind is null or p_kind not in ('highlight', 'task', 'override') then
    raise exception 'invalid_kind' using errcode = '22023';
  end if;
  if p_date is null then
    raise exception 'date_required' using errcode = '22023';
  end if;
  select r.range_start, r.range_end into v_start, v_end from freelance_share._range(v_cal) r;
  if p_date < v_start or p_date >= v_end then
    raise exception 'date_out_of_range' using errcode = '22023';
  end if;
  if v_title is null then
    raise exception 'title_required' using errcode = '22023';
  end if;
  if length(v_title) > 120 then
    raise exception 'title_too_long' using errcode = '22001';
  end if;
  if length(v_detail) > 1000 then
    raise exception 'detail_too_long' using errcode = '22001';
  end if;
  if length(v_editor) > 40 then
    raise exception 'editor_too_long' using errcode = '22001';
  end if;

  if p_id is null then
    insert into freelance.calendar_entries (calendar_id, date, kind, title, detail, updated_by, updated_at)
    values (v_cal, p_date, p_kind, v_title, v_detail, v_editor, now())
    returning * into v_row;
  else
    update freelance.calendar_entries
       set date = p_date, kind = p_kind, title = v_title, detail = v_detail,
           updated_by = v_editor, updated_at = now()
     where id = p_id
       and calendar_id = v_cal          -- never touch another calendar's row
    returning * into v_row;
    if not found then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
  end if;

  return to_jsonb(v_row) - 'calendar_id';
end $$;


-- delete_entry: scoped delete.
create or replace function freelance_share.delete_entry(p_token text, p_id uuid, p_editor text)
returns void
  language plpgsql security definer set search_path = '' as $$
declare
  v_cal uuid := freelance_share._calendar_for(p_token);
begin
  if length(btrim(p_editor)) > 40 then
    raise exception 'editor_too_long' using errcode = '22001';
  end if;
  delete from freelance.calendar_entries
   where id = p_id
     and calendar_id = v_cal;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
end $$;


-- save_focus: upsert one month's focus bullets. The month must be in range.
create or replace function freelance_share.save_focus(
  p_token text, p_month date, p_bullets text[], p_editor text
) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  v_cal     uuid := freelance_share._calendar_for(p_token);
  v_start   date;
  v_end     date;
  v_month   date;
  v_editor  text := nullif(btrim(p_editor), '');
  v_bullets text[];
  v_id      uuid;
  v_row     freelance.calendar_month_focus;
begin
  if p_month is null then
    raise exception 'month_required' using errcode = '22023';
  end if;
  v_month := date_trunc('month', p_month)::date;
  select r.range_start, r.range_end into v_start, v_end from freelance_share._range(v_cal) r;
  if v_month < v_start or v_month >= v_end then
    raise exception 'month_out_of_range' using errcode = '22023';
  end if;

  -- trim, drop blanks, keep order
  select coalesce(array_agg(btrim(u.b) order by u.ord), '{}'::text[])
    into v_bullets
    from unnest(coalesce(p_bullets, '{}'::text[])) with ordinality as u(b, ord)
   where btrim(u.b) <> '';
  if cardinality(v_bullets) > 12 then
    raise exception 'too_many_bullets' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_bullets) as x(b) where length(x.b) > 1000) then
    raise exception 'bullet_too_long' using errcode = '22001';
  end if;
  if length(v_editor) > 40 then
    raise exception 'editor_too_long' using errcode = '22001';
  end if;

  -- No unique key on (calendar_id, month), so find the row first.
  select f.id into v_id
    from freelance.calendar_month_focus f
   where f.calendar_id = v_cal
     and date_trunc('month', f.month)::date = v_month
   order by f.updated_at desc
   limit 1;

  if v_id is null then
    insert into freelance.calendar_month_focus (calendar_id, month, bullets, updated_by, updated_at)
    values (v_cal, v_month, v_bullets, v_editor, now())
    returning * into v_row;
  else
    update freelance.calendar_month_focus
       set bullets = v_bullets, updated_by = v_editor, updated_at = now()
     where id = v_id
       and calendar_id = v_cal
    returning * into v_row;
  end if;

  return to_jsonb(v_row) - 'calendar_id';
end $$;


-- save_idea: insert or scoped update. Ideas can be for any month.
create or replace function freelance_share.save_idea(
  p_token text, p_id uuid, p_month date, p_text text, p_done boolean, p_sort int, p_editor text
) returns jsonb
  language plpgsql security definer set search_path = '' as $$
declare
  v_cal    uuid := freelance_share._calendar_for(p_token);
  v_month  date;
  v_text   text := nullif(btrim(p_text), '');
  v_editor text := nullif(btrim(p_editor), '');
  v_row    freelance.calendar_ideas;
begin
  if p_month is null then
    raise exception 'month_required' using errcode = '22023';
  end if;
  v_month := date_trunc('month', p_month)::date;
  if v_text is null then
    raise exception 'text_required' using errcode = '22023';
  end if;
  if length(v_text) > 1000 then
    raise exception 'text_too_long' using errcode = '22001';
  end if;
  if length(v_editor) > 40 then
    raise exception 'editor_too_long' using errcode = '22001';
  end if;

  if p_id is null then
    insert into freelance.calendar_ideas (calendar_id, month, "text", done, sort_order, updated_by, updated_at)
    values (v_cal, v_month, v_text, coalesce(p_done, false), coalesce(p_sort, 0), v_editor, now())
    returning * into v_row;
  else
    update freelance.calendar_ideas
       set month = v_month, "text" = v_text,
           done = coalesce(p_done, done), sort_order = coalesce(p_sort, sort_order),
           updated_by = v_editor, updated_at = now()
     where id = p_id
       and calendar_id = v_cal          -- never touch another calendar's row
    returning * into v_row;
    if not found then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
  end if;

  return to_jsonb(v_row) - 'calendar_id';
end $$;


-- delete_idea: scoped delete.
create or replace function freelance_share.delete_idea(p_token text, p_id uuid, p_editor text)
returns void
  language plpgsql security definer set search_path = '' as $$
declare
  v_cal uuid := freelance_share._calendar_for(p_token);
begin
  if length(btrim(p_editor)) > 40 then
    raise exception 'editor_too_long' using errcode = '22001';
  end if;
  delete from freelance.calendar_ideas
   where id = p_id
     and calendar_id = v_cal;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
end $$;


-- ---------------------------------------------------------------------------
-- 5. Function grants: nothing by default, then exactly the six public ones
-- ---------------------------------------------------------------------------
revoke all on all functions in schema freelance_share from public, anon, authenticated;

grant execute on function freelance_share.get_calendar(text)                                    to anon, authenticated;
grant execute on function freelance_share.save_entry(text, uuid, date, text, text, text, text)  to anon, authenticated;
grant execute on function freelance_share.delete_entry(text, uuid, text)                        to anon, authenticated;
grant execute on function freelance_share.save_focus(text, date, text[], text)                  to anon, authenticated;
grant execute on function freelance_share.save_idea(text, uuid, date, text, boolean, int, text) to anon, authenticated;
grant execute on function freelance_share.delete_idea(text, uuid, text)                         to anon, authenticated;
-- _calendar_for and _range stay internal: no grants.
