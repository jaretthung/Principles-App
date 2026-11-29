-- Grant each role only what the app needs.
--
-- Supabase gives `anon` and `authenticated` every privilege on new tables in
-- `public`, and leaves row level security to hold the line. That has two gaps:
-- TRUNCATE ignores row level security, and a later table someone forgets to
-- protect would be open. So, explicitly:
--   anon           nothing (there is no signed-out view)
--   authenticated  read market and analysis tables; read and write its own
--                  learning rows (the policies limit which rows)
-- The daily job connects as the table owner and is unaffected.

revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;

grant select on
    instruments, prices_daily, prices_intraday, macro_series, calendar_events,
    daily_features, anomalies, hypotheses, analog_sets, sources, briefs,
    episodes, relationships, event_reactions
to authenticated;

grant select, insert, update, delete on
    journal, principles, principle_versions, principle_tests, predictions, agent_messages
to authenticated;

-- Future tables start closed; each migration grants what it needs.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
