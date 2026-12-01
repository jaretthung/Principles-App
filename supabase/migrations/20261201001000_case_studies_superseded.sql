-- Draft: not applied. A wrong case study can be withdrawn, once. Applies after 20261130000800.
--
-- The reviewer, 2026-12-01: a case study that passed its checks but is wrong could never be corrected. 0800
-- refuses every update, 0700 refuses every delete, and the primary key (ticker, day) refuses a second row. The
-- delete refusal's text ("retire it, or write a new one") pointed at a retire column that did not exist.
--
-- This adds superseded_at and superseded_reason, set together and once, by the table owner only (the daily
-- job's Manual task, or the owner in the dashboard): signed-in users have select alone, so they never reach
-- the update. Every other column stays fixed, as 0800 holds. A superseded case study is shown as withdrawn,
-- never as a cause, and is not researched again (its key stays taken); researching it afresh needs a later
-- migration that versions the key.

alter table case_studies
    add column superseded_at      timestamptz,
    add column superseded_reason  text check (superseded_reason is null
                                              or char_length(btrim(superseded_reason)) between 1 and 500),
    add constraint case_studies_superseded_together
        check ((superseded_at is null) = (superseded_reason is null));

comment on column case_studies.superseded_at is
    'When this case study was withdrawn as wrong; set once, with superseded_reason. The page then shows it as withdrawn, never as a cause.';
comment on column case_studies.superseded_reason is
    'Why it was withdrawn, in a sentence (1 to 500 characters); set once, with superseded_at.';

-- 0800's rule, with one way through: setting superseded_at and superseded_reason on a row that has neither,
-- every other column unchanged.
create or replace function case_studies_keep_fixed() returns trigger
language plpgsql set search_path = '' as $$
begin
    if old.superseded_at is null and new.superseded_at is not null
       and (to_jsonb(new) - 'superseded_at' - 'superseded_reason')
           = (to_jsonb(old) - 'superseded_at' - 'superseded_reason') then
        return new;
    end if;
    raise exception 'case study % % is fixed once written; a wrong one can only be marked superseded, once',
        old.ticker, old.day using errcode = 'check_violation';
end $$;

-- The delete refusal, in words that fit this table.
create or replace function case_studies_refuse_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'case study % % is never deleted: mark it superseded (superseded_at, superseded_reason)',
        old.ticker, old.day using errcode = 'check_violation';
end $$;

drop trigger case_studies_no_delete on case_studies;
create trigger case_studies_no_delete before delete on case_studies
    for each row execute function case_studies_refuse_delete();
