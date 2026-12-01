-- Past-case research, episodes and analogies. Applies after 20261130000600 (applied 2026-11-30).
--
--   case_studies  the cause of one past move (ticker, day), researched once, later, with hindsight, and
--                 kept: each (ticker, day) is paid for once. Written only by the daily job. Every row says
--                 hindsight = true (a check), so no reader can take it for a same-day finding. The cause
--                 counts (`mca causes`) never read this table. Move and outcome are not stored here: code
--                 recomputes them from prices for each pack.
--   episodes      a past story matched to today by mechanism (fiber 1996-2002, cloud 2010-2021). Gains its
--                 timeline, the instruments that carry it, a survivorship `coverage` block, a review status
--                 and how it was researched. A signed-in user reads an episode only once its status is
--                 'shown'. Any change to what an episode says sends it back to draft.
--   analogies     one theme of today against one episode: how they match and at least three ways they
--                 break (a check), the anchors the charts align on, and sources. Read only when it and its
--                 episode are both 'shown'; a change to what it says sends it back to draft.
--   principles    gain analogy_id: the analogy a claim came from, fixed once written like the rest of the
--                 claim. The browser may cite only an analogy it can read (a shown one).
--
-- Status: research lands as 'draft'. 'reviewed' and 'shown' are set as the table owner (the daily job's
-- Manual task, or the owner in the Supabase dashboard): no browser grant changes them. The procedure is
-- that the owner alone sets 'shown', after the reviewer session has read the episode against its sources;
-- the database cannot tell the owner's dashboard session from the daily job, so it holds the order
-- (draft -> reviewed -> shown) and not who.
--
-- No role deletes a case study, an episode or an analogy (truncate stays the table owner's). Spending on
-- all three is recorded per row in cost_usd; the writer's month-to-date guard must add these to the
-- briefs' usage before any paid research runs.

-- ============================================================ case_studies
create table case_studies (
    ticker            text not null references instruments (ticker) on delete restrict,
    day               date not null,
    research          jsonb not null check (jsonb_typeof(research) = 'object'),
    sources           jsonb not null default '[]' check (jsonb_typeof(sources) = 'array'),
    model             text not null,
    usage             jsonb,
    cost_usd          numeric(10, 4) not null check (cost_usd >= 0),
    validator         jsonb not null check (jsonb_typeof(validator) = 'object'),
    research_version  text not null,
    researched_at     timestamptz not null default now(),
    hindsight         boolean not null default true check (hindsight),
    primary key (ticker, day)
);

create index case_studies_researched_at_idx on case_studies (researched_at);   -- month-to-date spending

create trigger case_studies_no_delete before delete on case_studies
    for each row execute function refuse_delete();

-- ================================================================ episodes
alter table episodes
    add column timeline          jsonb not null default '[]' check (jsonb_typeof(timeline) = 'array'),
    add column instruments       jsonb not null default '[]' check (jsonb_typeof(instruments) = 'array'),
    add column coverage          jsonb check (coverage is null or jsonb_typeof(coverage) = 'object'),
    add column status            text not null default 'draft' check (status in ('draft', 'reviewed', 'shown')),
    add column model             text,
    add column usage             jsonb,
    add column cost_usd          numeric(10, 4) check (cost_usd >= 0),
    add column validator         jsonb check (validator is null or jsonb_typeof(validator) = 'object'),
    add column research_version  text,
    add column researched_at     timestamptz,
    add column reviewed_at       timestamptz,
    -- Survivorship: past the draft, an episode says how many of the names that carried it no longer
    -- trade, for the chart's "survivors only; N of M ..." label.
    add constraint episodes_coverage_past_draft check (
        status = 'draft' or (coverage ?& array['names', 'gone']
                             and jsonb_typeof(coverage -> 'names') = 'number'
                             and jsonb_typeof(coverage -> 'gone') = 'number')),
    add constraint episodes_checked_past_draft check (
        status = 'draft' or (validator is not null and reviewed_at is not null));

-- ================================================================ analogies
create table analogies (
    id                bigint generated always as identity primary key,
    slug              text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    theme             text not null check (theme ~ '^[a-z][a-z0-9_]*$'),     -- universe.py's theme key
    episode_id        bigint not null references episodes (id) on delete restrict,
    matches           jsonb not null check (jsonb_typeof(matches) = 'array' and jsonb_array_length(matches) >= 1),
    breaks            jsonb not null check (jsonb_typeof(breaks) = 'array' and jsonb_array_length(breaks) >= 3),
    anchors           jsonb not null check (jsonb_typeof(anchors) = 'array' and jsonb_array_length(anchors) >= 2),
    sources           jsonb not null default '[]' check (jsonb_typeof(sources) = 'array'),
    status            text not null default 'draft' check (status in ('draft', 'reviewed', 'shown')),
    model             text,
    usage             jsonb,
    cost_usd          numeric(10, 4) check (cost_usd >= 0),
    validator         jsonb check (validator is null or jsonb_typeof(validator) = 'object'),
    research_version  text,
    researched_at     timestamptz,
    reviewed_at       timestamptz,
    unique (theme, episode_id),
    constraint analogies_checked_past_draft check (
        status = 'draft' or (validator is not null and reviewed_at is not null))
);

create index analogies_episode_id_idx on analogies (episode_id);

-- ========================================== review order, and edits re-review
-- Status moves one step at a time, draft -> reviewed -> shown, or back to draft from anywhere; reviewed_at
-- is stamped on the step to reviewed. A change
-- to anything the episode or analogy says sends it back to draft, so a re-research never reaches the
-- page unreviewed.
create or replace function reviewed_keep_order() returns trigger
language plpgsql set search_path = '' as $$
declare
    said_new jsonb := to_jsonb(new) - array['status', 'reviewed_at'];
    said_old jsonb := to_jsonb(old) - array['status', 'reviewed_at'];
begin
    if said_new is distinct from said_old then
        new.status := 'draft';
        new.reviewed_at := null;
    elsif new.status is distinct from old.status
          and new.status <> 'draft'
          and (old.status, new.status) not in (('draft', 'reviewed'), ('reviewed', 'shown')) then
        raise exception '% % cannot go from % to %: draft, then reviewed, then shown',
            tg_table_name, old.id, old.status, new.status using errcode = 'check_violation';
    elsif old.status = 'draft' and new.status = 'reviewed' then
        new.reviewed_at := now();
    end if;
    return new;
end $$;

create trigger episodes_keep_order before update on episodes
    for each row execute function reviewed_keep_order();
create trigger analogies_keep_order before update on analogies
    for each row execute function reviewed_keep_order();

-- A row is born a draft, whatever the insert says.
create or replace function reviewed_start_draft() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.status := 'draft';
    new.reviewed_at := null;
    return new;
end $$;

create trigger episodes_start_draft before insert on episodes
    for each row execute function reviewed_start_draft();
create trigger analogies_start_draft before insert on analogies
    for each row execute function reviewed_start_draft();

create trigger episodes_no_delete before delete on episodes
    for each row execute function refuse_delete();
create trigger analogies_no_delete before delete on analogies
    for each row execute function refuse_delete();

-- ============================================================== principles
alter table principles
    add column analogy_id bigint references analogies (id) on delete restrict;

create index principles_analogy_id_idx on principles (analogy_id);

-- 0500's function with analogy_id added to the fixed columns.
create or replace function principles_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    if (new.user_id, new.statement, new.mechanism, new.conditions, new.prediction, new.test_spec,
        new.confidence, new.type, new.origin_date, new.origin_key, new.supersedes_id, new.created_at,
        new.analogy_id)
       is distinct from
       (old.user_id, old.statement, old.mechanism, old.conditions, old.prediction, old.test_spec,
        old.confidence, old.type, old.origin_date, old.origin_key, old.supersedes_id, old.created_at,
        old.analogy_id)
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

-- 0500's function, plus: a claim cites only an analogy its author can read. The function runs as the
-- caller, so for a signed-in user the lookup passes row level security and sees shown analogies only.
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
    if new.analogy_id is not null and not exists (select 1 from public.analogies x where x.id = new.analogy_id) then
        raise exception 'analogy % is not shown', new.analogy_id using errcode = 'insufficient_privilege';
    end if;
    return new;
end $$;

-- ================================================== Row level security
-- Real (non-anonymous) sign-ins read case studies; episodes and analogies only once shown. Only the
-- table owner (the daily job, or the owner in the dashboard) writes any of the three.
alter table case_studies enable row level security;
alter table analogies enable row level security;

create policy case_studies_read on case_studies for select to authenticated
    using (coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false);

alter policy episodes_read on episodes
    using (status = 'shown'
           and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false);

create policy analogies_read on analogies for select to authenticated
    using (status = 'shown'
           and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
           and exists (select 1 from public.episodes e where e.id = analogies.episode_id));   -- episodes' policy: shown

-- ================================================================= Grants
revoke all on case_studies, analogies from anon, authenticated;
grant select on case_studies, analogies to authenticated;
grant insert (analogy_id) on principles to authenticated;
