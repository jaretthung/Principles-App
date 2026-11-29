-- Indexes the Supabase performance advisor asked for: foreign keys without a
-- covering index, and the user_id column every learning-table policy filters on.
create index hypotheses_anomaly_id_idx on hypotheses (anomaly_id);
create index sources_hypothesis_id_idx on sources (hypothesis_id);
create index principles_origin_anomaly_id_idx on principles (origin_anomaly_id);
create index principle_tests_principle_id_idx on principle_tests (principle_id);

create index journal_user_id_idx on journal (user_id, date);
create index principles_user_id_idx on principles (user_id);
create index principle_versions_user_id_idx on principle_versions (user_id);
create index principle_tests_user_id_idx on principle_tests (user_id);
create index predictions_user_id_idx on predictions (user_id, status);
create index agent_messages_user_id_idx on agent_messages (user_id);
