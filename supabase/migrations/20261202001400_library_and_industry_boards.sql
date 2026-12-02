-- Draft, not applied: for the reviewer to read; the planner applies it after migration 1300 (it uses can_read()
-- from 1200, and the boards reference briefs).
--
-- The standard principles library and the industries & commodities board (analyst/schema/library_and_sectors.md,
-- sections A.4, B.3 and the reviewer's changes G and I, 2026-12-02). Five code-owned tables; the pack, its hash,
-- the brief and `principles` are untouched:
--
--   * library_versions: one row per (principle, version) of analyst/src/mca/library.toml, with its in-sample
--     history frozen at `added`. Written once; the only change ever made is setting superseded_by, once, when a
--     newer version of the same principle is added.
--   * library_board, industry_board: one document per saved-complete day and pack (C.1, C.2). Keyed by
--     (date, pack_hash), like brief_retimes: a board counts only while its pack_hash equals the day's current
--     briefs.pack_hash. A redone day with a new pack gets a new row; the old one stays and the page ignores it.
--     The job inserts with `on conflict do nothing`, so a re-run keeps the first snapshot (computed_at is shown).
--   * release_first_prints: each tracked release's headline as first published on its release day (ALFRED's
--     vintage dated that day), stored once and appended only on a release day, so no night refetches the full
--     vintage history (the reviewer's I). The library's surprise sizes and the pack's surprise table read the
--     same first prints.
--   * fund_refetches: each re-fetch of an industry fund's history after a split or dividend, and whether it
--     worked. A fund whose last re-fetch failed is shown `basis_stale` on the industries board (its stored
--     closes are on the old basis), and the nightly job tries it again until one succeeds. Insert-only.
--
-- Access: read like the other shared tables (can_read(), migration 1200); anon reads nothing and the browser writes
-- nothing. The daily job connects as the table owner. Tests: analyst/tests/test_migration_1400.py.

-- ============================================================ library_versions
create table library_versions (
    id             text not null check (id ~ '^[a-z0-9_]+$'),
    version        integer not null check (version >= 1),
    kind           text not null check (kind in ('forward', 'tracker', 'slow')),
    theme          text not null check (theme in ('rates_policy', 'inflation', 'dollar_commodities', 'credit',
                                                  'equity_leadership', 'volatility')),
    target_label   text not null check (target_label <> ''),
    statement      text not null check (statement <> ''),
    fails_when     text check (fails_when is null or fails_when <> ''),
    chain          jsonb not null check (jsonb_typeof(chain) = 'object'),
    test_spec      jsonb check (test_spec is null or jsonb_typeof(test_spec) = 'object'),
    display        jsonb check (display is null or jsonb_typeof(display) in ('object', 'array')),
    spec_text      text,
    units          text check (units is null or units in ('%', 'pp', 'bp')),
    regimes        text[] not null default '{}',
    added          date not null,
    note           text,
    history        jsonb check (history is null or jsonb_typeof(history) = 'object'),
    history_error  text,
    superseded_by  integer,
    engine_version text not null check (engine_version <> ''),
    created_at     timestamptz not null default now(),
    primary key (id, version),
    -- A forward claim is tested, says how it fails, and carries its history or the reason it has none.
    check (kind <> 'forward' or (test_spec is not null and fails_when is not null and spec_text is not null
                                 and units is not null and (history is not null or history_error is not null))),
    check (kind = 'forward' or (test_spec is null and history is null)),
    check (superseded_by is null or superseded_by > version),
    foreign key (id, superseded_by) references library_versions (id, version)
);
comment on table library_versions is
    'One row per version of a library.toml principle, its history frozen at `added`. Written once; superseded_by is '
    'set once.';
comment on column library_versions.theme is
    'The page''s grouping (library.toml); the label for each id is shipped in the board (library.THEMES).';
comment on column library_versions.target_label is
    'What the claim measures, in plain words: "2-year Treasury yield", "XLE vs SPY"; a tracker''s display series.';
comment on column library_versions.history is
    'The in-sample scorecard as of `added` (forward claims only); null with history_error when it could not be computed.';
comment on column library_versions.superseded_by is
    'The newer version of the same principle; set once, from null. Older versions stay readable with their numbers.';

create or replace function library_versions_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'library_versions rows are never deleted' using errcode = 'check_violation';
    end if;
    -- Only superseded_by may change, and only from null to a value.
    if (to_jsonb(new) - 'superseded_by') is distinct from (to_jsonb(old) - 'superseded_by')
       or old.superseded_by is not null or new.superseded_by is null then
        raise exception 'library_versions: only superseded_by may be set, once, from null'
            using errcode = 'check_violation';
    end if;
    return new;
end $$;
revoke execute on function library_versions_keep_fixed() from public, anon, authenticated;

create trigger library_versions_keep_fixed
    before update or delete on library_versions
    for each row execute function library_versions_keep_fixed();

-- ============================================================ The two boards
create table library_board (
    date        date not null references briefs (date),
    pack_hash   text not null check (pack_hash <> ''),
    version     text not null check (version <> ''),
    board       jsonb not null check (jsonb_typeof(board) = 'object'),
    computed_at timestamptz not null default now(),
    primary key (date, pack_hash) -- leads with date: the latest-board read and the foreign key's index
);
comment on table library_board is
    'The principles library''s nightly board (since-added panels, triggers, open cases) for a saved-complete day and '
    'pack. Written once.';
comment on column library_board.pack_hash is
    'The day''s pack_hash when the board was computed; the board counts only while it equals briefs.pack_hash.';

create table industry_board (
    date        date not null references briefs (date),
    pack_hash   text not null check (pack_hash <> ''),
    version     text not null check (version <> ''),
    board       jsonb not null check (jsonb_typeof(board) = 'object'),
    computed_at timestamptz not null default now(),
    primary key (date, pack_hash)
);
comment on table industry_board is
    'Returns, measured co-movement (not cause) and signal ratios for every sector, industry and commodity fund, for a '
    'saved-complete day and pack. Written once.';
comment on column industry_board.pack_hash is
    'The day''s pack_hash when the board was computed; the board counts only while it equals briefs.pack_hash.';

-- ============================================================ release_first_prints
create table release_first_prints (
    series       text not null check (series ~ '^[A-Z0-9_]+$'),
    release_date date not null,
    period       date not null check (period <= release_date),
    value        double precision not null check (value not in ('NaN', 'Infinity', '-Infinity')),
    vintage_date date not null check (vintage_date = release_date),
    created_at   timestamptz not null default now(),
    primary key (series, release_date)
);
comment on table release_first_prints is
    'Each tracked release''s headline as first published on its release day (ALFRED vintage dated that day); a change '
    'is against the prior period as published that same day. Written once; appended on release days only.';

-- ============================================================ fund_refetches
create table fund_refetches (
    ticker     text not null check (ticker ~ '^[A-Z0-9.]+$'),
    day        date not null,
    ok         boolean not null,
    reason     text check (ok = (reason is null)),
    created_at timestamptz not null default now(),
    primary key (ticker, day, ok)
);
comment on table fund_refetches is
    'Each re-fetch of an industry fund''s history after a split or dividend (the 16 board-only funds): a fund whose '
    'latest one failed is basis_stale on the industries board. Written once; one row per (ticker, day, outcome).';

-- ============================================================ Written once (the boards, first prints, re-fetches)
create or replace function library_written_once() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception '% rows are written once: % is refused', tg_table_name, tg_op
        using errcode = 'check_violation';
end $$;
revoke execute on function library_written_once() from public, anon, authenticated;

create trigger library_board_written_once
    before update or delete on library_board
    for each row execute function library_written_once();
create trigger industry_board_written_once
    before update or delete on industry_board
    for each row execute function library_written_once();
create trigger release_first_prints_written_once
    before update or delete on release_first_prints
    for each row execute function library_written_once();
create trigger fund_refetches_written_once
    before update or delete on fund_refetches
    for each row execute function library_written_once();

-- ============================================================ Access
alter table library_versions enable row level security;
alter table library_board enable row level security;
alter table industry_board enable row level security;
alter table release_first_prints enable row level security;
alter table fund_refetches enable row level security;
create policy library_versions_read on library_versions for select to authenticated
    using ((select public.can_read()));
create policy library_board_read on library_board for select to authenticated
    using ((select public.can_read()));
create policy industry_board_read on industry_board for select to authenticated
    using ((select public.can_read()));
create policy release_first_prints_read on release_first_prints for select to authenticated
    using ((select public.can_read()));
create policy fund_refetches_read on fund_refetches for select to authenticated
    using ((select public.can_read()));
revoke all on library_versions, library_board, industry_board, release_first_prints, fund_refetches
    from anon, authenticated;
grant select on library_versions, library_board, industry_board, release_first_prints, fund_refetches
    to authenticated;
