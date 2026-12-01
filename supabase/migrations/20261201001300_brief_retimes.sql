-- Draft, not applied: for the reviewer to read; the planner applies it after migration 1200 (it uses can_read()).
--
-- Retimes (option A, the planner, 2026-12-01). EODHD publishes a day's 5-minute bars hours after the close (11-30:
-- none at 19:07 ET, all by 07:02 ET next morning), so the evening run often saves cards whose timing reads
-- "unavailable: no 5-minute bars stored". The next evening's run, before its own day, re-fetches the bars for the
-- last 2 saved sessions and times those cards again (mca retime). Each result is one row here:
--
--   * The stored pack, its hash and the brief stay as they were: the hash is what the writer saw, and the brief's
--     prose is never rewritten. The page shows a retime beside the card, labelled "timed later, from bars
--     published after the brief", with retimed_at.
--   * cause_fit: the brief's cause_time checked again against the new timing (brief/cause.py fit), the same
--     check the validator made; null when the card has no brief cause to check.
--   * outcome 'never_served': the bars were still not served when the 2-session window closed; the card keeps
--     "unavailable" and the page can say why.
--   * Written once: a row is never updated or deleted (trigger below), and the job inserts with
--     `on conflict do nothing`, so a re-run changes nothing.
--
-- Access: read like the other shared tables (can_read(), migration 1200); the browser writes nothing. The daily job
-- connects as the table owner. Tests: analyst/tests/test_migration_1300.py, analyst/tests/test_retime.py.

create table brief_retimes (
    date            date not null references briefs (date),
    card_id         text not null check (card_id <> ''),
    ticker          text,
    outcome         text not null check (outcome in ('retimed', 'never_served')),
    timing          jsonb not null check (jsonb_typeof(timing) = 'object'),
    cause_fit       jsonb check (cause_fit is null or jsonb_typeof(cause_fit) = 'object'),
    bars            integer not null check (bars >= 0),
    retime_version  text not null,
    retimed_at      timestamptz not null default now(),
    primary key (date, card_id)            -- leads with date: also the index for the foreign key
);
comment on table brief_retimes is
    'A saved card timed again from 5-minute bars published after its brief (mca retime). Written once.';
comment on column brief_retimes.cause_fit is
    'The brief''s cause_time checked against the new timing; null when the card has no cause to check.';

-- ============================================================ Written once
create or replace function brief_retimes_written_once() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'brief_retimes rows are written once: % is refused', tg_op
        using errcode = 'check_violation';
end $$;
revoke execute on function brief_retimes_written_once() from public, anon, authenticated;

create trigger brief_retimes_written_once
    before update or delete on brief_retimes
    for each row execute function brief_retimes_written_once();

-- ============================================================ Access
alter table brief_retimes enable row level security;
create policy brief_retimes_read on brief_retimes for select to authenticated
    using ((select public.can_read()));
revoke all on brief_retimes from anon, authenticated;
grant select on brief_retimes to authenticated;
