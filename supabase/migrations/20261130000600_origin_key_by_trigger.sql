-- origin_key is filled by the database only. Draft: not applied; apply after 20261129000500.
--
-- 0500 let the owner send origin_key on insert, and its insert trigger filled it from origin_anomaly_id
-- only when none was sent, so a hand-typed key could name an anomaly the claim did not come from. Without
-- the grant the browser cannot send it; the trigger fills it whenever the claim cites an anomaly.
revoke insert (origin_key) on principles from authenticated;
