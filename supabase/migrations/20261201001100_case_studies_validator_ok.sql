-- Draft, not applied: for the reviewer to read; the planner applies it at once.
--
-- Additive only, ahead of the access change (migration 1200). Nothing is revoked and no policy changes, so the
-- live page keeps working as it is: it still selects `ok:validator->ok`, which reads the validator as before.
--
--   1. case_studies.validator_ok: the validator's verdict alone, a stored generated column. Once the front end
--      selects `ok:validator_ok` and that is deployed, migration 1200 narrows the column grants so no browser
--      reads the full validator.
--   2. The 1000 keep-fixed trigger compares the whole row before and after a supersede. In a BEFORE UPDATE
--      trigger a stored generated column is still null in NEW, so with validator_ok added it would always look
--      changed and every supersede would be refused. The function is redefined to leave validator_ok out;
--      validator, which it derives from, is still compared.
--
-- The daily job inserts case studies with an explicit column list (store.save_case), so the generated column needs
-- no change there. Tests: analyst/tests/test_migration_1100.py.

-- ============================================================ 1. validator_ok
alter table case_studies
    add column validator_ok boolean generated always as ((validator -> 'ok') = 'true'::jsonb) stored;
comment on column case_studies.validator_ok is
    'The validator''s verdict alone, for the page; the full validator stays with the daily job.';

-- ============================================================ 2. keep-fixed, without validator_ok
create or replace function case_studies_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    if old.superseded_at is null and new.superseded_at is not null
       and (to_jsonb(new) - 'superseded_at' - 'superseded_reason' - 'validator_ok')
           = (to_jsonb(old) - 'superseded_at' - 'superseded_reason' - 'validator_ok') then
        return new;
    end if;
    raise exception 'case study % % is fixed once written; a wrong one can only be marked superseded, once',
        old.ticker, old.day using errcode = 'check_violation';
end $$;
