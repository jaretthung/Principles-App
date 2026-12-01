-- Applied 2026-12-01. Revenue for company results, beside EPS. Applies after 20261130000800.
--
-- Finnhub's earnings calendar returns revenue actual and estimate with EPS; the event explainers show a
-- company's revenue against the estimate when these hold a value. Additive only: two nullable columns, no
-- default, no rewrite of stored rows, no change to grants (calendar_events' grants are table-wide). Until the
-- analyst writes them, they stay null and the page shows "not stored yet".

alter table calendar_events
    add column if not exists revenue_actual   double precision,   -- reported revenue, in dollars
    add column if not exists revenue_expected double precision;   -- the provider's revenue estimate, in dollars

comment on column calendar_events.revenue_actual is 'Company revenue as reported (dollars); null for non-earnings rows or until reported';
comment on column calendar_events.revenue_expected is 'The provider''s revenue estimate (dollars); the provider is in source; null when none';
