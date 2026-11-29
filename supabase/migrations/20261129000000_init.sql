-- Market Close Analyst: initial schema.
--
-- Three groups of tables:
--   Market    raw data, written only by the daily job
--   Analysis  what the job measured and (from Phase 2) what Claude wrote
--   Learning  your journal, principles and their track record
--
-- The daily job connects with the database connection string and bypasses
-- row level security. The web app signs in as you: it can read every
-- market and analysis row, and only your own learning rows.

-- =================================================================== Market
create table instruments (
    ticker        text primary key,
    name          text,
    asset_class   text not null,
    sector        text,
    industry      text,
    index_weight  double precision,          -- fraction of the S&P 500, from SPY holdings
    is_sp500      boolean not null default false,
    in_universe   boolean not null default false,  -- gets the full set of checks
    stands_for    text,                      -- "S&P 500" for SPY, "Gold" for GLD ...
    exchange      text not null default 'US',
    updated_at    timestamptz not null default now()
);

create table prices_daily (
    ticker     text not null references instruments (ticker) on update cascade on delete cascade,
    date       date not null,
    open       double precision,
    high       double precision,
    low        double precision,
    close      double precision,
    adj_close  double precision,             -- split and dividend adjusted; returns use this
    volume     double precision,
    source     text not null default 'eodhd',
    primary key (ticker, date)
);
create index prices_daily_date_idx on prices_daily (date);

create table prices_intraday (
    ticker  text not null references instruments (ticker) on update cascade on delete cascade,
    ts      timestamp not null,              -- US/Eastern wall-clock time of the bar's start
    open    double precision,
    high    double precision,
    low     double precision,
    close   double precision,
    volume  double precision,
    primary key (ticker, ts)
);

create table macro_series (
    series  text not null,                   -- DGS10, VIXCLS, BAMLH0A0HYM2, news:tariffs ...
    date    date not null,
    value   double precision,
    source  text not null,                   -- fred | treasury | gdelt
    primary key (series, date)
);
create index macro_series_date_idx on macro_series (date);

create table calendar_events (
    id          bigint generated always as identity primary key,
    event_key   text not null,               -- CPI, JOBS, FOMC, EARNINGS:NVDA ...
    name        text not null,
    date        date not null,
    time_et     text,                        -- '08:30', 'bmo', 'amc'
    ticker      text,
    actual      double precision,
    expected    double precision,            -- consensus; null until sourced
    prior       double precision,
    unit        text,
    source      text not null,
    source_url  text,
    unique (event_key, date)
);
create index calendar_events_date_idx on calendar_events (date);

-- ================================================================= Analysis
create table daily_features (
    date      date primary key,
    features  jsonb not null                 -- the ~20 numbers that describe the day
);

create table anomalies (
    id          bigint generated always as identity primary key,
    date        date not null,
    check_type  text not null check (check_type in (
                    'size', 'volume', 'own_way', 'broken_pair', 'under_surface',
                    'fear_gauge', 'streak', 'data_surprise', 'news_spike')),
    subject     text not null,               -- ticker, 'SPY|TLT', 'market:breadth', 'event:CPI' ...
    value       double precision,
    z           double precision,
    percentile  double precision,
    n_history   integer,
    direction   smallint,
    alpha       double precision not null,   -- chance of flagging on an ordinary day
    flagged     boolean not null,
    cluster     integer,                     -- card number for flagged rows, rarest = 1
    detail      jsonb not null default '{}',
    unique (date, check_type, subject)
);
create index anomalies_flagged_idx on anomalies (date) where flagged;

create table hypotheses (
    id                bigint generated always as identity primary key,
    date              date not null,
    cluster           integer,
    anomaly_id        bigint references anomalies (id) on delete set null,
    label             text not null check (label in ('measured', 'associated', 'proposed', 'tested')),
    statement         text not null,
    mechanism         text,
    bucket            text check (bucket in ('information', 'forced_flow', 'risk_appetite', 'no_clear_cause')),
    evidence_for      jsonb not null default '[]',
    evidence_against  jsonb not null default '[]',
    test_result       jsonb,
    created_at        timestamptz not null default now()
);

create table analog_sets (
    id        bigint generated always as identity primary key,
    date      date not null,
    method    text not null check (method in ('conditions', 'trigger', 'story')),
    subject   text not null default '',      -- '' for the market-wide set
    rule      text,
    matched   jsonb not null,                -- [{date, distance}, ...]
    outcomes  jsonb not null,                -- per horizon: analogs vs ordinary days
    unique (date, method, subject)
);

create table sources (
    id             bigint generated always as identity primary key,
    hypothesis_id  bigint references hypotheses (id) on delete cascade,
    url            text not null,
    publisher      text,
    published_at   timestamptz,
    summary        text,                     -- a short summary, never the article text
    is_primary     boolean not null default false,
    retrieved_at   timestamptz not null default now()
);

create table briefs (
    date        date primary key,
    status      text not null default 'stats_only'
                check (status in ('stats_only', 'drafted', 'validated', 'rejected')),
    data_pack   jsonb not null,              -- every number the brief may cite
    text_plain  text not null,               -- the Phase 1 statistics report
    text_final  text,                        -- Claude's brief (Phase 2)
    validator   jsonb,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

create table episodes (
    id          bigint generated always as identity primary key,
    slug        text not null unique,        -- 'taper-tantrum-2013'
    title       text not null,
    start_date  date not null,
    end_date    date,
    cause       text,
    mechanism   text,
    aftermath   text,
    tags        text[] not null default '{}',
    sources     jsonb not null default '[]'
);

create table relationships (
    date         date not null,
    a            text not null,
    b            text not null,
    window_days  integer not null check (window_days in (20, 60, 250)),
    correlation  double precision,
    beta         double precision,           -- b's move per 1% move in a
    lead_a_to_b  double precision,           -- corr(a yesterday, b today)
    lead_b_to_a  double precision,
    primary key (date, a, b, window_days)
);

create table event_reactions (
    event_id    bigint not null references calendar_events (id) on delete cascade,
    ticker      text not null,
    timing      text not null,
    r_30m       double precision,
    r_close     double precision,
    r_next_day  double precision,
    primary key (event_id, ticker)
);

-- ================================================================= Learning
create table journal (
    id          bigint generated always as identity primary key,
    user_id     uuid not null default auth.uid(),
    date        date not null,
    text        text not null,
    created_at  timestamptz not null default now()
);

create table principles (
    id                 bigint generated always as identity primary key,
    user_id            uuid not null default auth.uid(),
    statement          text not null,
    mechanism          text,
    conditions         text,
    prediction         text,
    test_spec          jsonb,                -- the structured history-test spec
    confidence         numeric check (confidence between 0 and 1),
    type               text not null default 'market' check (type in ('market', 'personal')),
    status             text not null default 'draft'
                       check (status in ('draft', 'testing', 'supported', 'revised', 'retired')),
    quality            jsonb,                -- {specific, falsifiable, mechanism, conditions}: booleans
    origin_date        date,
    origin_anomaly_id  bigint references anomalies (id) on delete set null,
    version            integer not null default 1,
    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now()
);

create table principle_versions (
    id            bigint generated always as identity primary key,
    user_id       uuid not null default auth.uid(),
    principle_id  bigint not null references principles (id) on delete cascade,
    version       integer not null,
    snapshot      jsonb not null,
    reason        text not null,
    created_at    timestamptz not null default now(),
    unique (principle_id, version)
);

create table principle_tests (
    id            bigint generated always as identity primary key,
    user_id       uuid not null default auth.uid(),
    principle_id  bigint not null references principles (id) on delete cascade,
    asof          date not null,
    spec          jsonb not null,
    result        jsonb not null,
    created_at    timestamptz not null default now()
);

create table predictions (
    id             bigint generated always as identity primary key,
    user_id        uuid not null default auth.uid(),
    principle_id   bigint not null references principles (id) on delete cascade,
    kind           text not null default 'market' check (kind in ('market', 'adherence')),
    trigger_date   date not null,
    due_date       date not null,
    spec           jsonb,
    outcome_value  double precision,
    hit            boolean,
    followed       boolean,                  -- adherence: did you follow the rule?
    status         text not null default 'open' check (status in ('open', 'scored', 'void')),
    scored_at      timestamptz,
    unique (principle_id, trigger_date, kind)
);

create table agent_messages (
    id               bigint generated always as identity primary key,
    user_id          uuid not null default auth.uid(),
    conversation_id  uuid not null,
    role             text not null check (role in ('user', 'assistant', 'tool')),
    content          jsonb not null,
    created_at       timestamptz not null default now()
);
create index agent_messages_conversation_idx on agent_messages (conversation_id, created_at);

-- ======================================================= Row level security
do $$
declare t text;
begin
    foreach t in array array[
        'instruments', 'prices_daily', 'prices_intraday', 'macro_series', 'calendar_events',
        'daily_features', 'anomalies', 'hypotheses', 'analog_sets', 'sources', 'briefs',
        'episodes', 'relationships', 'event_reactions'
    ] loop
        execute format('alter table %I enable row level security', t);
        execute format('create policy %I on %I for select to authenticated using (true)', t || '_read', t);
    end loop;
    foreach t in array array[
        'journal', 'principles', 'principle_versions', 'principle_tests', 'predictions', 'agent_messages'
    ] loop
        execute format('alter table %I enable row level security', t);
        execute format(
            'create policy %I on %I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
            t || '_own', t);
    end loop;
end $$;
