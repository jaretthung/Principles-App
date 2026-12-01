-- Draft: not applied. A case study is written once. Applies after 20261130000700.
--
-- The reviewer, 2026-11-30: the daily job must never update a case_studies row once written. A case is
-- researched once, with hindsight, and paid for once; changing one later would rewrite what the page has
-- already shown. The analyst only inserts (store.save_case); this holds every role to it, the table owner
-- included. A new research version is a decision for a later migration, not an update.

create or replace function case_studies_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'case study % % is fixed once written', old.ticker, old.day using errcode = 'check_violation';
end $$;

create trigger case_studies_keep_fixed before update on case_studies
    for each row execute function case_studies_keep_fixed();
