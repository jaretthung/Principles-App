-- Reading market and analysis tables needs a real (non-anonymous) sign-in.
--
-- The read policies allowed any session in the `authenticated` role. Supabase
-- anonymous sign-ins also carry that role, with `is_anonymous: true` in the
-- token. The app already rejects anonymous sessions and anonymous sign-ins are
-- off in the project settings; this makes the database refuse them too, in
-- case either changes.
--
-- A token without the claim (older tokens, or the service role) counts as not
-- anonymous. The daily job connects as the table owner, which bypasses row
-- level security, and is unaffected. `(select auth.jwt())` is evaluated once
-- per query, not once per row.

do $$
declare t text;
begin
    foreach t in array array[
        'instruments', 'prices_daily', 'prices_intraday', 'macro_series', 'calendar_events',
        'daily_features', 'anomalies', 'hypotheses', 'analog_sets', 'sources', 'briefs',
        'episodes', 'relationships', 'event_reactions'
    ] loop
        execute format(
            'alter policy %I on %I using (coalesce(((select auth.jwt()) ->> ''is_anonymous'')::boolean, false) = false)',
            t || '_read', t);
    end loop;
end $$;
