-- Draft, not applied: for the reviewer to read; the owner applies it (the planner, 2026-12-08: applied Thursday with
-- the owner present, before the first by-hand paid morning edition). It uses can_read() (migration 1200).
--
-- The morning briefing (mca.morning; contract morning-render/1, analyst/src/mca/morning/contract.py). Two tables:
--
--   * morning_briefs: one edition per date, the render the page reads. The job upserts it: a model edition is kept
--     unless --force replaces it, a code edition is retried. A replaced edition's render is not kept (the planner,
--     Q7): morning_usage keeps every run, and a --force run records the replaced render's hash in its entry.
--   * morning_usage: every run's spend, written once, never updated or deleted, read by nobody's browser. It also
--     holds the lock for one paid edition per date (below).
--
-- The job writes both as the table owner, through the direct connection, exactly as it writes briefs: the owner
-- bypasses RLS (no FORCE ROW LEVEL SECURITY), so RLS with no write policy refuses every other role and not the job.
-- Tests: analyst/tests/test_migration_1600.py.

-- ============================================================ morning_briefs
-- Columns mirror the render's own fields, and each mirror is checked against the render, so the column the page
-- filters on and the field it prints can never disagree. A hand withhold sets both in one statement:
--   update morning_briefs set status = 'withheld', render = jsonb_set(render, '{status}', '"withheld"')
--   where date = '...';
-- A statement that sets only one of them is refused.
create table morning_briefs (
    date            date primary key,
    status          text not null check (status in ('ok', 'withheld')),
    written_by      text not null check (written_by in ('model', 'code')),
    reason          text check (reason is null
                                or reason in ('morning_off', 'writer_off', 'unreachable', 'guard', 'failed')),
    version         text not null check (version = 'morning-render/1'),
    basis_date      date not null,
    basis_pack_hash text check (basis_pack_hash is null or basis_pack_hash ~ '^sha256:[0-9a-f]{64}$'),
    render          jsonb not null check (jsonb_typeof(render) = 'object'),
    draft           jsonb check (draft is null or jsonb_typeof(draft) = 'object'),
    saved_at        timestamptz not null default now(),
    check ((written_by = 'model') = (reason is null)),
    check (basis_date < date),
    -- The mirrors, null-safe: a CHECK that comes out null passes, so a render missing a key must fail them, not
    -- skip them (the reviewer's G1). 'YYYY-MM-DD' reads as the same date under every DateStyle.
    check (render ->> 'status' is not distinct from status),
    check (render ->> 'written_by' is not distinct from written_by),
    check (render ->> 'version' is not distinct from version),
    check (render ->> 'date' is not null and (render ->> 'date')::date = date),
    check (render -> 'markets' ->> 'basis_date' is not null
           and (render -> 'markets' ->> 'basis_date')::date = basis_date),
    check (render -> 'fallback' ->> 'reason' is not distinct from reason)
);
comment on table morning_briefs is
    'The morning briefing: one edition per date (morning-render/1). Readers see status ok only.';
comment on column morning_briefs.render is
    'The page''s edition. status, written_by, version, date, markets.basis_date and fallback.reason equal their columns.';
comment on column morning_briefs.draft is
    'The write call''s draft as returned, for the record. Not granted to readers.';
comment on column morning_briefs.basis_pack_hash is
    'The stored pack_hash of the basis close''s day when the edition was written. Not granted to readers.';

alter table morning_briefs enable row level security;
-- A withheld edition is shown to nobody, the owner included: the page skips it (prev/next too).
create policy morning_briefs_read on morning_briefs for select to authenticated
    using ((select public.can_read()) and status = 'ok');
revoke all on morning_briefs from anon, authenticated;
grant select (date, status, render) on morning_briefs to authenticated;

-- ============================================================ morning_usage
-- One row per step of a run, as the nightly writer's briefs.usage entries are, in typed columns:
--   reserved  before the first paid call: cost_usd is the plan's high estimate. It counts as spent until a row
--             settles or releases it (store.effective_usage), so a run that dies mid-call keeps its reservation.
--   settled   after a run that paid: cost_usd is what it spent. reservation = the reserved row's id.
--   released  after a run that spent nothing (the model unreachable before any billed call): cost_usd 0.
--             reservation = the reserved row's id. It frees the date for one more paid try.
--   code      a run that never reserved (MCA_MORNING=off, the writer off, a guard): cost_usd 0.
-- entry is the full usage entry (nightly.usage_entry's shape); cost_usd is its cost, typed, for the guards.
--
-- One paid edition per date (the planner's (c), the reviewer's O1): the reservation insert is the lock. The unique
-- index below admits one 'reserved' row per (date, gen) without second_paid, and the trigger admits a reservation
-- only at gen = the number of released rows for the date. So a second paid run for a date is refused unless the
-- first released (spent nothing); two runs racing for one date cannot both reserve. Only a by-hand run with the
-- explicit second_paid input (default false; --force alone does not lift it) reserves past the lock.
--
-- Runbook, an orphaned reservation (a run that died after reserving, so no row closes it): it holds the date and
-- counts at its high estimate in the guards. Close it by hand, as the owner, with one row naming it (same date and
-- gen): 'settled' with what the provider's console shows was billed for that run, or 'released' (cost 0) only when
-- nothing was billed, which also frees the date for one more paid try. Nothing is ever updated or deleted.
create table morning_usage (
    id          uuid primary key default gen_random_uuid(),
    date        date not null,   -- the edition's date; no foreign key: the reservation is written before the edition
    at          timestamptz not null default now(),
    kind        text not null check (kind in ('reserved', 'settled', 'released', 'code')),
    gen         integer not null default 0 check (gen >= 0),
    second_paid boolean not null default false,
    reservation uuid references morning_usage (id),
    cost_usd    numeric(12, 6) not null check (cost_usd >= 0),
    entry       jsonb not null check (jsonb_typeof(entry) = 'object'),
    check ((kind in ('settled', 'released')) = (reservation is not null)),
    check (kind not in ('released', 'code') or cost_usd = 0),
    check (kind = 'reserved' or not second_paid),
    check (kind in ('reserved', 'settled', 'released') or gen = 0)
);
comment on table morning_usage is
    'Every morning run''s spend, and the lock for one paid edition per date. Written once; read by no browser.';
comment on column morning_usage.gen is
    'A reservation''s try for its date: the number of released rows for the date when it was reserved.';

create unique index morning_one_paid on morning_usage (date, gen) where kind = 'reserved' and not second_paid;
-- One settle or release per reservation; also the index for the foreign key.
create unique index morning_usage_closed_once on morning_usage (reservation) where reservation is not null;
create index morning_usage_at on morning_usage (at);   -- the month's spend

-- ============================================================ The insert rules
create or replace function morning_usage_insert_rules() returns trigger
language plpgsql set search_path = '' as $$
declare
    r public.morning_usage%rowtype;
    released integer;
begin
    if new.kind in ('settled', 'released') then
        select * into r from public.morning_usage where id = new.reservation;
        if not found or r.kind <> 'reserved' or r.date <> new.date or r.gen <> new.gen then
            raise exception 'morning_usage: a % row must close a reserved row of the same date and gen', new.kind
                using errcode = 'check_violation';
        end if;
    elsif new.kind = 'reserved' and not new.second_paid then
        select count(*) into released
        from public.morning_usage u join public.morning_usage res on res.id = u.reservation
        where u.date = new.date and u.kind = 'released' and not res.second_paid;
        if new.gen <> released then
            raise exception 'morning_usage: a reservation for % must be at gen % (its released tries), not %',
                new.date, released, new.gen using errcode = 'check_violation';
        end if;
    end if;
    return new;
end $$;
revoke execute on function morning_usage_insert_rules() from public, anon, authenticated;

create trigger morning_usage_insert_rules
    before insert on morning_usage
    for each row execute function morning_usage_insert_rules();

-- ============================================================ Written once
create or replace function morning_usage_written_once() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'morning_usage rows are written once: % is refused', tg_op
        using errcode = 'check_violation';
end $$;
revoke execute on function morning_usage_written_once() from public, anon, authenticated;

create trigger morning_usage_written_once
    before update or delete on morning_usage
    for each row execute function morning_usage_written_once();
-- A row trigger does not see TRUNCATE.
create trigger morning_usage_never_truncated
    before truncate on morning_usage
    for each statement execute function morning_usage_written_once();

-- ============================================================ Access
-- RLS on with no policy, and no grant: a browser role is refused before RLS is consulted (permission denied).
alter table morning_usage enable row level security;
revoke all on morning_usage from anon, authenticated;
