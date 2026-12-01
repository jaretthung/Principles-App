-- Draft, not applied: for the reviewer to read; the planner applies it once the front end selects
-- `ok:validator_ok` (added by migration 1100) and that is deployed.
--
-- Invited viewers. The owner's decision: real data for a small, invited group (a school group project), not open
-- sign-up. With Google sign-in on, anyone who signs up gets the `authenticated` role, so "signed in" can no
-- longer mean "may read". After this migration a signed-in account reads the shared market and analysis tables
-- only if it is the owner or its confirmed email is on the invite list; an uninvited account reads nothing.
--
--   1. app_viewers: the invite list, one lower-cased email per row. Only the table owner (the planner, by SQL)
--      reads or writes it; the browser cannot, like app_owner.
--   2. my_access(): 'owner', 'reader' or 'none' for the caller, and nothing about any other account. The page
--      calls it to choose what to show. can_read() := my_access() in ('owner', 'reader'), so the two agree by
--      construction; every shared table's read policy uses can_read().
--   3. Column grants: no browser, the owner's included, reads the writer's draft or usage, or the model, usage,
--      cost or full validator of a case study, an episode or an analogy; case_studies.validator_ok (migration
--      1100) carries the one validator field the page shows. The page reads no episode or analogy yet. BEFORE APPLYING: the front end must select `ok:validator_ok` in place of
--      `ok:validator->ok` (web/lib/past-cases.ts), or the page's case-study read fails.
--   4. journal and agent_messages: per-user reads stay; writes for the owner only. Until now any account could
--      write unbounded rows there, and a viewer could plant text an agent might read.
--
-- Why the invite match reads auth.users, not the token or user_metadata:
--   * auth.users.email is the address Supabase verified: Google sign-in sets it from Google's verified address,
--     and an email change only lands there once the new address is confirmed. email_confirmed_at not null is
--     checked as well, so an unconfirmed sign-up with an invited address is refused.
--   * raw_user_meta_data (the token's user_metadata) is written by the user (auth.updateUser({ data })), so an
--     email placed there would let anyone claim an invite. It is never read.
--   * The token's own `email` claim is a copy made when the token was issued: it stays valid for up to an hour
--     after the account changes, and carries no confirmation time. auth.users is current on every query.
--   my_access() is security definer, so it can read auth.users and app_viewers, which the caller cannot; it only
--   ever looks up the caller's own row (auth.uid()), and returns one word.
--
-- Adding a viewer (the planner, as the table owner, in the SQL editor):
--     insert into public.app_viewers (email, note) values (lower(btrim('Viewer@Example.com')), 'school group');
-- Removing one: delete from public.app_viewers where email = lower(btrim('Viewer@Example.com'));
-- The viewer signs in with Google (or a confirmed email) using that address; access follows on the next query.
--
-- Unchanged: the daily job connects as the table owner, which bypasses row level security and column grants.
-- principles, principle_versions, principle_tests, predictions and market_views keep their policies: reads are
-- per user, inserts need owner_uid(), and the browser has no update or delete grant beyond principles.status on
-- its own rows. Three-account tests: analyst/tests/test_demo_access.py.

-- ============================================================ 1. app_viewers
create table app_viewers (
    email     text primary key check (email = lower(btrim(email)) and email like '_%@_%'),
    note      text,
    added_at  timestamptz not null default now()
);
comment on table app_viewers is
    'Invited viewers, by confirmed email (lower-cased). Read and written by the table owner only.';
alter table app_viewers enable row level security;   -- no policies: only the table owner reads or writes it
revoke all on app_viewers from anon, authenticated;

-- ============================================================ 2. my_access() and can_read()
-- An anonymous sign-in is 'none' whatever its id (the 0300 rule), checked on the token and on the account.
create or replace function my_access() returns text
language sql stable security definer set search_path = '' as $$
    select case
        when (select auth.uid()) is null
          or coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) then 'none'
        when (select auth.uid()) = (select public.owner_uid()) then 'owner'
        when exists (
            select 1
            from auth.users u
            join public.app_viewers v on v.email = lower(btrim(u.email))
            where u.id = (select auth.uid())
              and u.email_confirmed_at is not null
              and coalesce(u.is_anonymous, false) = false
        ) then 'reader'
        else 'none'
    end
$$;
comment on function my_access() is
    'The caller''s access: owner, reader (an invited, confirmed email) or none. Nothing about any other account.';
revoke execute on function my_access() from public, anon;
grant execute on function my_access() to authenticated;

create or replace function can_read() returns boolean
language sql stable security definer set search_path = '' as $$
    select (select public.my_access()) in ('owner', 'reader')
$$;
comment on function can_read() is 'my_access() in (owner, reader): the read policies of the shared tables.';
revoke execute on function can_read() from public, anon;
grant execute on function can_read() to authenticated;

-- ============================================================ Shared tables: invited reads
-- `(select ...)` is evaluated once per query, not once per row.
do $$
declare t text;
begin
    foreach t in array array[
        'instruments', 'prices_daily', 'prices_intraday', 'macro_series', 'calendar_events',
        'daily_features', 'anomalies', 'hypotheses', 'analog_sets', 'sources', 'briefs',
        'relationships', 'event_reactions', 'case_studies'
    ] loop
        execute format('alter policy %I on %I using ((select public.can_read()))', t || '_read', t);
    end loop;
end $$;

alter policy episodes_read on episodes
    using (status = 'shown' and (select public.can_read()));
alter policy analogies_read on analogies
    using (status = 'shown' and (select public.can_read())
           and exists (select 1 from public.episodes e where e.id = analogies.episode_id));

-- ============================================================ 3. Column grants
-- briefs: everything but the writer's raw draft and its usage (the page reads date, status, pack_hash,
-- data_pack, rendered, validator).
revoke select on briefs from authenticated;
grant select (date, status, data_pack, text_plain, text_final, validator, created_at, updated_at, pack_hash, rendered)
    on briefs to authenticated;

-- case_studies: the research and its sources, never the model, usage, cost or the validator's detail.
revoke select on case_studies from authenticated;
grant select (ticker, day, research, sources, validator_ok, research_version, researched_at, hindsight,
              superseded_at, superseded_reason)
    on case_studies to authenticated;

-- episodes and analogies: what they say and their review state, never the model, usage, cost or validator.
-- Their read policies already show only status 'shown' rows (section 2).
revoke select on episodes from authenticated;
grant select (id, slug, title, start_date, end_date, cause, mechanism, aftermath, tags, sources, timeline,
              instruments, coverage, status, research_version, researched_at, reviewed_at)
    on episodes to authenticated;
revoke select on analogies from authenticated;
grant select (id, slug, theme, episode_id, matches, breaks, anchors, sources, status, research_version,
              researched_at, reviewed_at)
    on analogies to authenticated;

-- ============================================================ 4. journal and agent_messages
do $$
declare t text;
begin
    foreach t in array array['journal', 'agent_messages'] loop
        execute format('drop policy %I on %I', t || '_own', t);
        execute format('create policy %I on %I for select to authenticated using (user_id = (select auth.uid()))',
                       t || '_read', t);
        execute format('create policy %I on %I for insert to authenticated with check '
                       '(user_id = (select auth.uid()) and (select public.my_access()) = ''owner'')', t || '_insert', t);
        execute format('create policy %I on %I for update to authenticated using '
                       '(user_id = (select auth.uid()) and (select public.my_access()) = ''owner'') with check '
                       '(user_id = (select auth.uid()) and (select public.my_access()) = ''owner'')', t || '_update', t);
        execute format('create policy %I on %I for delete to authenticated using '
                       '(user_id = (select auth.uid()) and (select public.my_access()) = ''owner'')', t || '_delete', t);
    end loop;
end $$;
