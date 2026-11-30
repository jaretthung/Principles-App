-- The owner writes claims and views; code scores them. Draft: not applied.
--
-- Rule: the owner authors words and specs, never scores. Every row the owner
-- writes is fixed once written (a change is a new row linked to the old one),
-- and every score is written by the daily job, which connects as the table
-- owner and bypasses row level security. Triggers hold the fixed columns
-- against every role, the daily job included, so a code bug cannot rewrite
-- history either.
--
--   principles  a claim in the owner's words with its structured test spec
--               (the analyst's history_test form). The spec never changes; a
--               revised claim is a new row whose supersedes_id names the old
--               one. in_sample is the history score the daily job computes
--               once, as of the last close at or before created_at, and then
--               never changes. The owner may change only status.
--   views       a dated call: instrument (or instrument against a benchmark),
--               direction, horizon in sessions, the reason, optional cause
--               type and principle. It starts at the first close after
--               created_at and is scored at the close `horizon` sessions
--               later. The daily job fills start_date and closes_at on its
--               next run, then the outcome once closes_at has closed.
--
-- The existing scored tables (principle_tests, predictions,
-- principle_versions) become read-only for the owner: the daily job writes
-- them. Nothing in the analyst writes any of these tables yet.

-- ============================================================== principles
alter table principles
    add column supersedes_id bigint unique references principles (id) on delete restrict,
    add column in_sample     jsonb,
    -- not valid: holds for every new row without failing the migration on a row written before it
    add constraint principles_spec_is_object
        check (test_spec is null or jsonb_typeof(test_spec) = 'object') not valid,
    add constraint principles_not_self_superseding
        check (supersedes_id is null or supersedes_id <> id);

create or replace function principles_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    if (new.user_id, new.statement, new.mechanism, new.conditions, new.prediction, new.test_spec,
        new.confidence, new.type, new.origin_date, new.origin_anomaly_id, new.supersedes_id, new.created_at)
       is distinct from
       (old.user_id, old.statement, old.mechanism, old.conditions, old.prediction, old.test_spec,
        old.confidence, old.type, old.origin_date, old.origin_anomaly_id, old.supersedes_id, old.created_at) then
        raise exception 'a principle is fixed once written: write a new one with supersedes_id = %', old.id
            using errcode = 'check_violation';
    end if;
    if old.in_sample is not null and new.in_sample is distinct from old.in_sample then
        raise exception 'the in-sample score of principle % is frozen', old.id using errcode = 'check_violation';
    end if;
    new.updated_at := now();
    return new;
end $$;

create trigger principles_keep_fixed before update on principles
    for each row execute function principles_keep_fixed();

-- =================================================================== views
create table views (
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
    constraint views_benchmark_iff_relative
        check ((direction in ('over', 'under')) = (benchmark is not null)),
    constraint views_benchmark_differs check (benchmark is distinct from instrument),
    constraint views_closes_after_start check (closes_at is null or closes_at > start_date)
);

create index views_user_id_idx on views (user_id, created_at);
create index views_principle_id_idx on views (principle_id);
create index views_due_idx on views (closes_at) where scored_at is null;

create or replace function views_keep_fixed() returns trigger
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

create trigger views_keep_fixed before update on views
    for each row execute function views_keep_fixed();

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
create trigger views_link_same_owner before insert on views
    for each row execute function principle_link_same_owner('principle_id');

-- ================================================== Row level security
-- A real (non-anonymous) sign-in inserts its own rows and reads its own rows.
-- No delete policy anywhere; the only update policy is principles.status.
alter table views enable row level security;

drop policy principles_own on principles;
drop policy principle_versions_own on principle_versions;
drop policy principle_tests_own on principle_tests;
drop policy predictions_own on predictions;

create policy principles_read on principles for select to authenticated
    using (user_id = (select auth.uid()));
create policy principles_write on principles for insert to authenticated
    with check (
        user_id = (select auth.uid())
        and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false);
create policy principles_status on principles for update to authenticated
    using (user_id = (select auth.uid()))
    with check (user_id = (select auth.uid()));

create policy views_read on views for select to authenticated
    using (user_id = (select auth.uid()));
create policy views_write on views for insert to authenticated
    with check (
        user_id = (select auth.uid())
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
-- Explicit for views too: Supabase's default privileges depend on the role that creates a table.
revoke all on principles, principle_versions, principle_tests, predictions, views from anon, authenticated;
grant select on principles, principle_versions, principle_tests, predictions, views to authenticated;
grant insert (statement, mechanism, conditions, prediction, test_spec, confidence, type,
              origin_date, origin_anomaly_id, supersedes_id) on principles to authenticated;
grant update (status) on principles to authenticated;
grant insert (instrument, benchmark, direction, horizon, reason, cause_type, principle_id)
    on views to authenticated;
