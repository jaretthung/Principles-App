-- The owner writes claims and views; code scores them. Draft: not applied.
--
-- Rule: the owner authors words and specs, never scores. Every row the owner
-- writes is fixed once written (a change is a new row linked to the old one),
-- and every score is written by the daily job, which connects as the table
-- owner and bypasses row level security. Triggers hold the fixed columns
-- against every role, the daily job included, so a code bug cannot rewrite
-- history either.
--
--   app_owner   the one account this app belongs to. Only it may write
--               principles and market views, and the daily job scores only
--               its rows. Empty until the owner sets it (see the analyst
--               README); until then no account can write either table.
--   principles  a claim in the owner's words with its structured test spec
--               (the analyst's history_test form). The spec never changes; a
--               revised claim is a new row whose supersedes_id names the old
--               one. in_sample is the history score the daily job computes
--               once, as of the last close at or before created_at, and then
--               never changes. The owner may change only status, and only
--               to draft, testing or retired: supported and revised are
--               verdicts, set by code. origin_key names the anomaly a claim
--               came from as date|check_type|subject, which survives a
--               re-save of that day (anomaly ids do not).
--   market_views a dated call: instrument (or instrument against a benchmark),
--               direction, horizon in sessions, the reason, optional cause
--               type and principle. It starts at the first close after
--               created_at and is scored at the close `horizon` sessions
--               later. The daily job fills start_date and closes_at on its
--               next run, then the outcome once closes_at has closed.
--
-- The existing scored tables (principle_tests, predictions,
-- principle_versions) become read-only for the owner: the daily job writes
-- them. Nothing in the analyst writes any of these tables yet. No role deletes
-- a principle or a market view, the daily job included.

-- =============================================================== app_owner
create table app_owner (
    user_id   uuid primary key,
    only_one  boolean not null default true unique check (only_one)   -- at most one row
);
alter table app_owner enable row level security;   -- no policies: only the table owner reads or writes it
revoke all on app_owner from anon, authenticated;

-- The policies below call this as the signed-in user, who cannot read app_owner.
create or replace function owner_uid() returns uuid
language sql stable security definer set search_path = '' as $$
    select user_id from public.app_owner
$$;
revoke execute on function owner_uid() from public, anon;
grant execute on function owner_uid() to authenticated;

-- ============================================================== principles
alter table principles
    add column supersedes_id bigint unique references principles (id) on delete restrict,
    add column in_sample     jsonb,
    add column origin_key    text check (origin_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[|][a-z_]+[|].+$'),
    add constraint principles_not_self_superseding
        check (supersedes_id is null or supersedes_id <> id);

-- Rows written before this migration get their key now, before the fixed-columns trigger exists.
update principles p
   set origin_key = a.date::text || '|' || a.check_type || '|' || a.subject
  from anomalies a
 where a.id = p.origin_anomaly_id and p.origin_key is null;

create or replace function principles_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    if (new.user_id, new.statement, new.mechanism, new.conditions, new.prediction, new.test_spec,
        new.confidence, new.type, new.origin_date, new.origin_key, new.supersedes_id, new.created_at)
       is distinct from
       (old.user_id, old.statement, old.mechanism, old.conditions, old.prediction, old.test_spec,
        old.confidence, old.type, old.origin_date, old.origin_key, old.supersedes_id, old.created_at)
       -- origin_anomaly_id may only go to null: re-saving a day deletes its anomalies (on delete set null)
       or (new.origin_anomaly_id is not null and new.origin_anomaly_id is distinct from old.origin_anomaly_id) then
        raise exception 'a principle is fixed once written: write a new one with supersedes_id = %', old.id
            using errcode = 'check_violation';
    end if;
    if old.in_sample is not null and new.in_sample is distinct from old.in_sample then
        raise exception 'the in-sample score of principle % is frozen', old.id using errcode = 'check_violation';
    end if;
    -- supported and revised are verdicts: a signed-in user may not set them
    if current_user in ('authenticated', 'anon') and new.status is distinct from old.status
       and new.status not in ('draft', 'testing', 'retired') then
        raise exception 'status % is set by the daily job, not by hand', new.status
            using errcode = 'insufficient_privilege';
    end if;
    new.updated_at := now();
    return new;
end $$;

create trigger principles_keep_fixed before update on principles
    for each row execute function principles_keep_fixed();

-- On insert: the spec is a JSON object, and origin_key is filled from origin_anomaly_id when not sent.
-- The spec is checked here, not by a constraint: a not valid check is re-checked on every update, so a
-- row written before this migration with another spec could then never be updated, not even by the
-- on delete set null of a re-saved day. The spec never changes after insert, so this check is complete.
create or replace function principles_on_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
    if new.test_spec is not null and jsonb_typeof(new.test_spec) <> 'object' then
        raise exception 'test_spec must be a JSON object' using errcode = 'check_violation';
    end if;
    if new.origin_key is null and new.origin_anomaly_id is not null then
        select a.date::text || '|' || a.check_type || '|' || a.subject into new.origin_key
        from public.anomalies a where a.id = new.origin_anomaly_id;
    end if;
    return new;
end $$;

create trigger principles_on_insert before insert on principles
    for each row execute function principles_on_insert();

-- History is never deleted, by any role (truncate is the table owner's alone).
create or replace function refuse_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception '% rows are never deleted: retire it, or write a new one', tg_table_name
        using errcode = 'check_violation';
end $$;

create trigger principles_no_delete before delete on principles
    for each row execute function refuse_delete();

-- ============================================================ market_views
create table market_views (
    id            bigint generated always as identity primary key,
    user_id       uuid not null default auth.uid(),
    created_at    timestamptz not null default now(),
    -- what the owner writes
    instrument    text not null check (length(instrument) between 1 and 40),
    benchmark     text check (length(benchmark) between 1 and 40),
    direction     text not null check (direction in ('up', 'down', 'over', 'under')),
    horizon       integer not null check (horizon between 1 and 252),
    reason        text not null check (length(btrim(reason)) > 0),
    cause_type    text check (cause_type in (
                      'own_results', 'own_news', 'deal', 'analyst_rating', 'peer_read_through',
                      'economic_data', 'central_bank', 'government_policy', 'geopolitical',
                      'rates_or_dollar', 'commodity', 'flows')),
    principle_id  bigint references principles (id) on delete restrict,
    -- what the daily job writes
    start_date    date,
    closes_at     date,
    move          double precision,          -- % return, or bp for a yield or spread; against benchmark for over/under
    hit           boolean,
    outcome       jsonb,                     -- start and end values, units, the benchmark's move, or why void
    scored_at     timestamptz,
    constraint market_views_benchmark_iff_relative
        check ((direction in ('over', 'under')) = (benchmark is not null)),
    constraint market_views_benchmark_differs check (benchmark is distinct from instrument),
    constraint market_views_closes_after_start check (closes_at is null or closes_at > start_date)
);

create index market_views_user_id_idx on market_views (user_id, created_at);
create index market_views_principle_id_idx on market_views (principle_id);
create index market_views_due_idx on market_views (closes_at) where scored_at is null;

create or replace function market_views_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    if (new.user_id, new.created_at, new.instrument, new.benchmark, new.direction, new.horizon,
        new.reason, new.cause_type, new.principle_id)
       is distinct from
       (old.user_id, old.created_at, old.instrument, old.benchmark, old.direction, old.horizon,
        old.reason, old.cause_type, old.principle_id) then
        raise exception 'a view is fixed once written: write a new one' using errcode = 'check_violation';
    end if;
    if (old.start_date is not null and new.start_date is distinct from old.start_date)
       or (old.closes_at is not null and new.closes_at is distinct from old.closes_at) then
        raise exception 'the dates of view % are set', old.id using errcode = 'check_violation';
    end if;
    if old.scored_at is not null
       and (new.move, new.hit, new.outcome, new.scored_at) is distinct from (old.move, old.hit, old.outcome, old.scored_at) then
        raise exception 'view % is already scored', old.id using errcode = 'check_violation';
    end if;
    return new;
end $$;

create trigger market_views_keep_fixed before update on market_views
    for each row execute function market_views_keep_fixed();
create trigger market_views_no_delete before delete on market_views
    for each row execute function refuse_delete();

-- ============================================== links stay within one owner
-- A revision supersedes, and a view cites, only a principle of the same
-- owner. Checked in a trigger, not a policy: a principles policy that reads
-- principles is refused as recursive. The trigger runs as the caller, so for
-- a signed-in owner the lookup sees only their own principles; for the daily
-- job it guards against a code bug.
create or replace function principle_link_same_owner() returns trigger
language plpgsql set search_path = '' as $$
declare linked bigint := (to_jsonb(new) ->> tg_argv[0])::bigint;  -- the link column's name
begin
    if linked is not null and not exists (
        select 1 from public.principles p where p.id = linked and p.user_id = new.user_id) then
        raise exception 'principle % is not one of yours', linked using errcode = 'insufficient_privilege';
    end if;
    return new;
end $$;

create trigger principles_link_same_owner before insert on principles
    for each row execute function principle_link_same_owner('supersedes_id');
create trigger market_views_link_same_owner before insert on market_views
    for each row execute function principle_link_same_owner('principle_id');

-- ================================================== Row level security
-- The owner's real (non-anonymous) sign-in inserts its own rows; every
-- account reads only its own rows.
-- No delete policy anywhere; the only update policy is principles.status.
alter table market_views enable row level security;

drop policy principles_own on principles;
drop policy principle_versions_own on principle_versions;
drop policy principle_tests_own on principle_tests;
drop policy predictions_own on predictions;

create policy principles_read on principles for select to authenticated
    using (user_id = (select auth.uid()));
create policy principles_write on principles for insert to authenticated
    with check (
        user_id = (select auth.uid())
        and user_id = (select public.owner_uid())   -- null while app_owner is empty: refused
        and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false);
create policy principles_status on principles for update to authenticated
    using (user_id = (select auth.uid()))
    with check (user_id = (select auth.uid()));

create policy market_views_read on market_views for select to authenticated
    using (user_id = (select auth.uid()));
create policy market_views_write on market_views for insert to authenticated
    with check (
        user_id = (select auth.uid())
        and user_id = (select public.owner_uid())   -- null while app_owner is empty: refused
        and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false);

create policy principle_versions_read on principle_versions for select to authenticated
    using (user_id = (select auth.uid()));
create policy principle_tests_read on principle_tests for select to authenticated
    using (user_id = (select auth.uid()));
create policy predictions_read on predictions for select to authenticated
    using (user_id = (select auth.uid()));

-- ================================================================= Grants
-- Column grants: the browser cannot set user_id, created_at, status on insert,
-- or any score column, whatever it sends.
-- Explicit for market_views too: Supabase's default privileges depend on the role that creates a table.
revoke all on principles, principle_versions, principle_tests, predictions, market_views from anon, authenticated;
grant select on principles, principle_versions, principle_tests, predictions, market_views to authenticated;
grant insert (statement, mechanism, conditions, prediction, test_spec, confidence, type,
              origin_date, origin_anomaly_id, origin_key, supersedes_id) on principles to authenticated;
grant update (status) on principles to authenticated;
grant insert (instrument, benchmark, direction, horizon, reason, cause_type, principle_id)
    on market_views to authenticated;
