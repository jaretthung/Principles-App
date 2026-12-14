-- Draft, not applied: for the reviewer to read; the owner applies it. It uses my_access() (migration 1200) and
-- reads briefs.usage (0400), the research tables (0700) and morning_usage (1600) for the shared monthly guard.
--
-- The owner's chat and quiz (the tutor). Everything here is the owner's alone: every policy is
--   user_id = (select auth.uid()) and (select public.my_access()) = 'owner'
-- (1200's form for journal and agent_messages). Readers, guests and anon match no policy; anon holds no grant.
--
-- The browser writes almost nothing directly. Messages, quiz rows, memories and spend go through the functions
-- below (security definer, search_path ''), each of which refuses a non-owner caller and returns jsonb:
-- {ok: true, ...} or {ok: false, reason, ...}. A refusal writes nothing. The direct writes left are a thread's
-- title and archive, and retiring a memory.
--
-- Spend (chat_usage, chat_reserve, chat_settle): a reservation before every model request, at the request's upper
-- bound; a settle at message_stop with the final usage; nothing else closes it. A request that opened and never
-- finished keeps its reservation open at its estimate, for the day and month it was made in (no sweeper). Caps:
-- CHAT_DAY_USD a New York day, CHAT_MONTH_USD a UTC month, and the shared MONTHLY_GUARD_USD over every writer
-- (month_spend_usd: the nightly writer, research, the morning edition and chat). The numbers live in one place,
-- chat_constants(), pinned to web/fixtures/prices.json and to analyst/src/mca/brief/cost.py by tests.
--
-- Known limit (README, "guard-lock"): chat reservations serialise on one advisory lock (ADVISORY KEY below); the
-- nightly and morning jobs check the guard in Python and insert without it, so a chat reservation and a nightly or
-- morning reservation in the same second can pass the $90 guard by at most one chat estimate (<= $0.50) plus one
-- high estimate of the other run (<= $1.50 morning, <= $6.00 nightly). A later unit makes both take the lock.
--
-- Tests: analyst/tests/test_migration_1700.py.

-- ============================================================ The numbers, in one place
-- CHAT_CALL_MAX_USD: the dearest request the route may send. claude-sonnet-5-5, 150,000 input tokens priced as
-- cache writes (1.25 x $2.00/M) = $0.375, plus max_tokens 8,000 at $10.00/M = $0.08: $0.455 <= $0.50. The route
-- estimates each request the same way (input tokens x 1.25 x input price + max_tokens x output price) and never
-- clamps: a larger estimate is refused (over_call_max).
create or replace function chat_constants() returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object(
        'model', 'claude-sonnet-5-5',
        'prices', jsonb_build_object('input', 2.0, 'output', 10.0, 'cache_read', 0.10, 'cache_write_x', 1.25),
        'prices_read', '2026-11-29',
        'call_max_usd', 0.50,
        'day_usd', 2.00,
        'month_usd', 20.00,
        'month_guard_usd', 90.00,
        'day_zone', 'America/New_York',
        'month_zone', 'UTC',
        'max_rounds', 6,
        'max_tokens', 8000,
        'max_input_tokens', 150000,
        'quiz_busy_seconds', 90,
        'advisory_key', 1700)
$$;
comment on function chat_constants() is
    'The chat limits and prices, in one place (internal; the page reads chat_limits()).';
revoke execute on function chat_constants() from public, anon, authenticated;

-- ============================================================ chat_threads
create table chat_threads (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null default auth.uid(),
    title       text not null default '' check (char_length(title) <= 200),
    created_at  timestamptz not null default now(),
    archived_at timestamptz,
    unique (id, user_id)
);
comment on table chat_threads is
    'The owner''s conversations. Archived, never deleted from the browser (a by-hand delete: README).';

-- ============================================================ chat_messages
-- One row per turn part, in order (seq):
--   user       the owner's typed text only, in text; content null. The only role chat_remember searches.
--   assistant  text = the visible answer; content = the API blocks as sent (thinking, text, tool_use);
--              marks = the route's checks of the answer, set once by chat_mark.
--   tool       content = the capped tool_result blocks; text null. Replayed as user-role API messages.
--   context    the thread's data block (date, attached day ...), once, at seq 1; text null. Replayed in front of
--              the first owner text, in one user-role API message.
-- The size CHECKs are backstops in characters (char_length), never bytes; the route's own caps sit far below them.
-- content::text is jsonb's text form, which puts a space after each ':' and ',', so it runs a little above
-- JSON.stringify's length for the same blocks.
create table chat_messages (
    id         uuid primary key default gen_random_uuid(),
    thread_id  uuid not null,
    user_id    uuid not null,
    seq        integer not null check (seq >= 1),
    role       text not null check (role in ('user', 'assistant', 'tool', 'context')),
    text       text,
    content    jsonb,
    marks      jsonb,
    marked_at  timestamptz,
    created_at timestamptz not null default now(),
    unique (thread_id, seq),
    unique (id, user_id),
    foreign key (thread_id, user_id) references chat_threads (id, user_id) on delete cascade,
    check (role <> 'user' or (text is not null and char_length(btrim(text)) >= 1 and char_length(text) <= 8000
                              and content is null)),
    check (role <> 'assistant' or (text is not null and char_length(text) <= 200000 and content is not null
                                   and jsonb_typeof(content) = 'array' and char_length(content::text) <= 200000)),
    check (role <> 'tool' or (text is null and content is not null and jsonb_typeof(content) = 'array'
                              and char_length(content::text) <= 32000)),
    check (role <> 'context' or (text is null and content is not null and jsonb_typeof(content) in ('object', 'array')
                                 and char_length(content::text) <= 16000 and seq = 1)),
    check ((marks is null) = (marked_at is null)),
    check (marks is null or (role = 'assistant' and jsonb_typeof(marks) = 'object'
                             and char_length(marks::text) <= 16000))
);
comment on table chat_messages is
    'A thread''s turns, written once through chat_append; an assistant row''s marks are set once (chat_mark).';
create unique index chat_messages_one_context on chat_messages (thread_id) where role = 'context';
create index chat_messages_user_role on chat_messages (user_id, role);

-- ============================================================ The quiz
-- quiz_items: one question per subject, ever (unique across asked and skipped). Open = asked, neither answered nor
-- skipped. An open quiz closes chat everywhere (chat_reserve's purpose rule). quiz_grades is its own table, so a
-- grade cannot exist without its answer, an answer never changes, and nothing is graded twice.
-- reasoning_only: set when asked, never changed. Such an item has no stored cause to mark the answer against (a
-- day with none stored, or a view, which always is): its grade stores mechanism and direction as null, "not
-- graded", never as 0, which would read as wrong.
create table quiz_items (
    id             uuid primary key default gen_random_uuid(),
    user_id        uuid not null,
    thread_id      uuid not null,
    subject_kind   text not null check (subject_kind in ('day', 'view', 'event')),
    subject_key    text not null check (char_length(subject_key) between 1 and 200),
    subject_date   date not null,
    question       text not null check (char_length(btrim(question)) >= 1 and char_length(question) <= 4000),
    facts          jsonb check (facts is null
                                or (jsonb_typeof(facts) = 'object' and char_length(facts::text) <= 16000)),
    reasoning_only boolean not null,
    asked_at       timestamptz not null default now(),
    skipped_at     timestamptz,
    check (subject_kind <> 'view' or reasoning_only),
    unique (user_id, subject_kind, subject_key),
    unique (id, user_id),
    foreign key (thread_id, user_id) references chat_threads (id, user_id)
);
comment on table quiz_items is
    'Each quiz question with its stored facts. A subject is asked once, ever; skipped_at is set once.';

create table quiz_answers (
    id           uuid primary key default gen_random_uuid(),
    quiz_item_id uuid not null unique,
    user_id      uuid not null,
    answer       text not null check (char_length(btrim(answer)) >= 1 and char_length(answer) <= 4000),
    confidence   smallint not null check (confidence between 0 and 100),
    answered_at  timestamptz not null default now(),
    unique (id, user_id),
    foreign key (quiz_item_id, user_id) references quiz_items (id, user_id)
);
comment on table quiz_answers is 'One answer per question, written once.';

-- A lesson the owner may keep as a memory: at most 300 characters, and no link, domain-like token or markup.
-- The same test is chat_lesson_ok() below and the CHECKs on quiz_grades.lesson and on a lesson memory's text;
-- a test holds the three equal.
-- A mark's reason (quiz_reason): the same test at 140 characters, the domain's CHECK and quiz_grade's drop rule
-- (chat_lesson_ok and at most 140); a test holds them equal. Shown with the grade; never searched or remembered.
create domain quiz_reason as text check (value is null or (
    char_length(btrim(value)) between 1 and 140
    and position('://' in value) = 0 and position('www.' in lower(value)) = 0
    and value !~ '[<>]'
    and value collate "und-x-icu" !~* '\m[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\M'));

-- mechanism and direction are null together, on a reasoning-only item only (quiz_grade): "not graded". A mark's
-- reason is null when the mark is.
create table quiz_grades (
    id              uuid primary key default gen_random_uuid(),
    answer_id       uuid not null unique,
    user_id         uuid not null,
    mechanism       smallint check (mechanism between 0 and 2),
    direction       smallint check (direction between 0 and 2),
    evidence        smallint not null check (evidence between 0 and 2),
    alternative     smallint not null check (alternative between 0 and 2),
    calibration     smallint not null check (calibration between 0 and 2),
    mechanism_reason   quiz_reason,
    direction_reason   quiz_reason,
    evidence_reason    quiz_reason,
    alternative_reason quiz_reason,
    calibration_reason quiz_reason,
    lesson          text check (lesson is null or (
                        char_length(btrim(lesson)) between 1 and 300
                        and position('://' in lesson) = 0 and position('www.' in lower(lesson)) = 0
                        and lesson !~ '[<>]'
                        and lesson collate "und-x-icu" !~* '\m[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\M')),
    lesson_keepable boolean not null,
    model           text not null check (char_length(model) between 1 and 100),
    graded_at       timestamptz not null default now(),
    unique (id, user_id),
    foreign key (answer_id, user_id) references quiz_answers (id, user_id),
    check (lesson is not null or not lesson_keepable),
    check ((mechanism is null) = (direction is null)),
    check (mechanism is not null or mechanism_reason is null),
    check (direction is not null or direction_reason is null)
);
comment on table quiz_grades is
    'One grade per answer, written once. lesson_keepable: the route''s figure check passed and the lesson is clean.';

-- ============================================================ chat_memories
-- What the tutor remembers. owner_words memories (view, profile) are spans of the owner's own typed words
-- (chat_remember); a lesson is a kept grade's lesson (chat_keep_lesson), its text copied from the grade. Editing a
-- memory is a new row that supersedes the old one, which is retired in the same call. Retiring is the one direct
-- browser update.
create table chat_memories (
    id                uuid primary key default gen_random_uuid(),
    user_id           uuid not null,
    kind              text not null check (kind in ('view', 'lesson', 'profile')),
    origin            text not null check (origin in ('owner_words', 'tutor')),
    text              text not null check (char_length(text) between 1 and 300),
    change_my_mind    text check (change_my_mind is null or char_length(change_my_mind) between 1 and 300),
    check_by          date,
    status            text not null default 'active' check (status in ('active', 'retired')),
    source_message_id uuid,
    source_grade_id   uuid,
    supersedes        uuid,
    created_at        timestamptz not null default now(),
    retired_at        timestamptz,
    unique (id, user_id),
    foreign key (source_message_id, user_id) references chat_messages (id, user_id)
        on delete set null (source_message_id),
    foreign key (source_grade_id, user_id) references quiz_grades (id, user_id),
    foreign key (supersedes, user_id) references chat_memories (id, user_id),
    check ((status = 'retired') = (retired_at is not null)),
    check ((kind = 'lesson') = (origin = 'tutor')),
    check ((kind = 'lesson') = (source_grade_id is not null)),
    check (kind <> 'lesson' or (source_message_id is null and change_my_mind is null and check_by is null
                                and position('://' in text) = 0 and position('www.' in lower(text)) = 0
                                and text !~ '[<>]'
                                and text collate "und-x-icu" !~* '\m[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\M')),
    check (kind = 'view' or (check_by is null and change_my_mind is null))
);
comment on table chat_memories is
    'The tutor''s memories: the owner''s own words (view, profile) or a kept lesson. Retired, never edited.';
create unique index chat_memories_one_lesson_per_grade on chat_memories (source_grade_id)
    where source_grade_id is not null;
create unique index chat_memories_superseded_once on chat_memories (supersedes) where supersedes is not null;
create index chat_memories_user_status on chat_memories (user_id, status);

-- ============================================================ chat_usage
-- One row per step, as morning_usage:
--   reserved  before a model request: cost_usd = the request's estimate (its upper bound). It counts as spent
--             until a row settles or releases it, so a request that opened and never finished keeps it.
--   settled   at message_stop: cost_usd = the request's cost from its final usage. reservation = the reserved row.
--   released  the request never reached the model: cost 0. reservation = the reserved row.
-- Read by no browser (chat_spend() gives the page its totals). Written once: never updated or deleted.
-- Runbook, an orphaned reservation: it counts at its estimate until closed. Close it by hand, as the table owner,
-- with one 'settled' row naming it (cost = what the provider's console shows was billed for that request) or one
-- 'released' row (cost 0) only when nothing was billed.
create table chat_usage (
    id                 uuid primary key default gen_random_uuid(),
    user_id            uuid not null,
    at                 timestamptz not null default now(),
    kind               text not null check (kind in ('reserved', 'settled', 'released')),
    purpose            text check (purpose in ('chat', 'grade')),
    thread_id          uuid,          -- no foreign key: spend outlives a thread deleted by hand
    item_id            uuid,
    reservation        uuid references chat_usage (id),
    cost_usd           numeric(12, 6) not null check (cost_usd >= 0),
    model              text,
    input_tokens       integer check (input_tokens >= 0),
    output_tokens      integer check (output_tokens >= 0),
    cache_read_tokens  integer check (cache_read_tokens >= 0),
    cache_write_tokens integer check (cache_write_tokens >= 0),
    round              smallint check (round between 1 and 6),
    entry              jsonb not null default '{}' check (jsonb_typeof(entry) = 'object'),
    check ((kind in ('settled', 'released')) = (reservation is not null)),
    check ((kind = 'reserved') = (purpose is not null)),
    check (kind <> 'reserved' or cost_usd > 0),
    check (kind <> 'released' or cost_usd = 0),
    check (kind <> 'settled' or (model is not null and input_tokens is not null and output_tokens is not null
                                 and cache_read_tokens is not null and cache_write_tokens is not null
                                 and round is not null))
);
comment on table chat_usage is 'Every chat request''s spend: reserved, then settled or released. Written once.';
create unique index chat_usage_closed_once on chat_usage (reservation) where reservation is not null;
create index chat_usage_at on chat_usage (at);

-- ============================================================ Row rules (triggers)
-- A browser role is current_user anon or authenticated; the triggers test it inline (a helper function would need
-- a browser grant to be called from a trigger firing as that role).
-- chat_threads: created_at is the server's; a thread is archived once, at now(), and stays archived. A thread whose
-- quiz item is neither skipped nor graded is not archived (quiz_unfinished): chat_reserve refuses an archived
-- thread, so it could never be graded, and an open quiz closes chat everywhere. An item only ever moves towards
-- skipped or graded, and is only created with a fresh thread, so this check needs no lock.
create or replace function chat_threads_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        new.created_at := now();
        new.archived_at := null;
        return new;
    end if;
    if new.id <> old.id or new.user_id <> old.user_id or new.created_at <> old.created_at then
        raise exception 'chat_threads: only title and archived_at change' using errcode = 'check_violation';
    end if;
    if new.archived_at is distinct from old.archived_at then
        if old.archived_at is not null then
            raise exception 'chat_threads: an archived thread stays archived' using errcode = 'check_violation';
        end if;
        if exists (select 1 from public.quiz_items i
                   where i.thread_id = old.id and i.skipped_at is null
                     and not exists (select 1 from public.quiz_answers a join public.quiz_grades g on g.answer_id = a.id
                                     where a.quiz_item_id = i.id)) then
            raise exception 'chat_threads: quiz_unfinished: skip or finish the quiz before archiving its thread'
                using errcode = 'check_violation';
        end if;
        new.archived_at := now();
    end if;
    return new;
end $$;
revoke execute on function chat_threads_rules() from public, anon, authenticated;
create trigger chat_threads_rules before insert or update on chat_threads
    for each row execute function chat_threads_rules();

-- chat_messages: written once; marks set once (chat_mark), nothing else ever changes. A browser role may not
-- delete or truncate; the table owner may, by hand (README).
create or replace function chat_messages_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
    if current_user in ('anon', 'authenticated') then
        raise exception 'chat_messages: % is refused', tg_op using errcode = 'check_violation';
    end if;
    if tg_op = 'UPDATE' then
        if old.marks is not null or new.marks is null
           or (to_jsonb(new) - 'marks' - 'marked_at') <> (to_jsonb(old) - 'marks' - 'marked_at') then
            raise exception 'chat_messages: a message is written once; only its marks are set, once'
                using errcode = 'check_violation';
        end if;
        new.marked_at := now();
        return new;
    end if;
    if tg_op = 'DELETE' then
        return old;
    end if;
    return null;
end $$;
revoke execute on function chat_messages_rules() from public, anon, authenticated;
create trigger chat_messages_rules before update or delete on chat_messages
    for each row execute function chat_messages_rules();
create trigger chat_messages_never_truncated_by_browser before truncate on chat_messages
    for each statement execute function chat_messages_rules();

-- chat_memories: retiring (active -> retired, at now()) is the only change; a lesson's text is its grade's.
create or replace function chat_memories_rules() returns trigger
language plpgsql set search_path = '' as $$
declare
    kept text;
begin
    if tg_op = 'INSERT' then
        new.created_at := now();
        new.status := 'active';
        new.retired_at := null;
        if new.kind = 'lesson' then
            select g.lesson into kept from public.quiz_grades g
            where g.id = new.source_grade_id and g.user_id = new.user_id and g.lesson_keepable;
            if kept is null then
                raise exception 'chat_memories: a lesson is a keepable grade''s lesson'
                    using errcode = 'check_violation';
            end if;
            new.text := kept;
        end if;
        return new;
    end if;
    -- A message deleted by hand (its thread deleted) sets source_message_id null: the foreign key's own action.
    if old.source_message_id is not null and new.source_message_id is null
       and (to_jsonb(new) - 'source_message_id') = (to_jsonb(old) - 'source_message_id') then
        return new;
    end if;
    if old.status <> 'active' or new.status <> 'retired'
       or (to_jsonb(new) - 'status' - 'retired_at') <> (to_jsonb(old) - 'status' - 'retired_at') then
        raise exception 'chat_memories: retiring an active memory is the only change' using errcode = 'check_violation';
    end if;
    new.retired_at := now();
    return new;
end $$;
revoke execute on function chat_memories_rules() from public, anon, authenticated;
create trigger chat_memories_rules before insert or update on chat_memories
    for each row execute function chat_memories_rules();

-- quiz_items: skipped_at is set once, at now(); nothing else changes.
create or replace function quiz_items_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        new.asked_at := now();
        new.skipped_at := null;
        return new;
    end if;
    if old.skipped_at is not null or new.skipped_at is null
       or (to_jsonb(new) - 'skipped_at') <> (to_jsonb(old) - 'skipped_at') then
        raise exception 'quiz_items: skipping is the only change, once' using errcode = 'check_violation';
    end if;
    new.skipped_at := now();
    return new;
end $$;
revoke execute on function quiz_items_rules() from public, anon, authenticated;
create trigger quiz_items_rules before insert or update on quiz_items
    for each row execute function quiz_items_rules();

-- quiz_answers, quiz_grades: written once, by everyone. A browser role may not delete; the table owner may (README).
create or replace function quiz_written_once() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        if tg_table_name = 'quiz_answers' then
            new.answered_at := now();
        else
            new.graded_at := now();
        end if;
        return new;
    end if;
    if tg_op = 'UPDATE' or current_user in ('anon', 'authenticated') then
        raise exception '%: rows are written once: % is refused', tg_table_name, tg_op
            using errcode = 'check_violation';
    end if;
    return old;
end $$;
revoke execute on function quiz_written_once() from public, anon, authenticated;
create trigger quiz_answers_written_once before insert or update or delete on quiz_answers
    for each row execute function quiz_written_once();
create trigger quiz_grades_written_once before insert or update or delete on quiz_grades
    for each row execute function quiz_written_once();

-- chat_usage: a close names a reserved row of the same user; nothing is ever updated, deleted or truncated.
create or replace function chat_usage_insert_rules() returns trigger
language plpgsql set search_path = '' as $$
declare
    r public.chat_usage%rowtype;
begin
    if new.kind in ('settled', 'released') then
        select * into r from public.chat_usage where id = new.reservation;
        if not found or r.kind <> 'reserved' or r.user_id <> new.user_id then
            raise exception 'chat_usage: a % row must close a reserved row of the same user', new.kind
                using errcode = 'check_violation';
        end if;
    end if;
    return new;
end $$;
revoke execute on function chat_usage_insert_rules() from public, anon, authenticated;
create trigger chat_usage_insert_rules before insert on chat_usage
    for each row execute function chat_usage_insert_rules();

create or replace function chat_usage_written_once() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'chat_usage rows are written once: % is refused', tg_op using errcode = 'check_violation';
end $$;
revoke execute on function chat_usage_written_once() from public, anon, authenticated;
create trigger chat_usage_written_once before update or delete on chat_usage
    for each row execute function chat_usage_written_once();
create trigger chat_usage_never_truncated before truncate on chat_usage
    for each statement execute function chat_usage_written_once();

-- ============================================================ Access
-- RLS on every table. The owner's policies; no other role matches. Column grants: never user_id.
alter table chat_threads enable row level security;
alter table chat_messages enable row level security;
alter table quiz_items enable row level security;
alter table quiz_answers enable row level security;
alter table quiz_grades enable row level security;
alter table chat_memories enable row level security;
alter table chat_usage enable row level security;   -- no policy, no grant: a browser is refused outright

do $$
declare t text;
begin
    foreach t in array array['chat_threads', 'chat_messages', 'quiz_items', 'quiz_answers', 'quiz_grades',
                             'chat_memories'] loop
        execute format('create policy %I on %I for select to authenticated using '
                       '(user_id = (select auth.uid()) and (select public.my_access()) = ''owner'')', t || '_read', t);
    end loop;
end $$;
create policy chat_threads_insert on chat_threads for insert to authenticated
    with check (user_id = (select auth.uid()) and (select public.my_access()) = 'owner');
create policy chat_threads_update on chat_threads for update to authenticated
    using (user_id = (select auth.uid()) and (select public.my_access()) = 'owner')
    with check (user_id = (select auth.uid()) and (select public.my_access()) = 'owner');
create policy chat_memories_retire on chat_memories for update to authenticated
    using (user_id = (select auth.uid()) and (select public.my_access()) = 'owner')
    with check (user_id = (select auth.uid()) and (select public.my_access()) = 'owner');

revoke all on chat_threads, chat_messages, quiz_items, quiz_answers, quiz_grades, chat_memories, chat_usage
    from anon, authenticated;
grant select (id, title, created_at, archived_at) on chat_threads to authenticated;
grant insert (title) on chat_threads to authenticated;
grant update (title, archived_at) on chat_threads to authenticated;
grant select (id, thread_id, seq, role, text, content, marks, marked_at, created_at) on chat_messages to authenticated;
grant select (id, thread_id, subject_kind, subject_key, subject_date, question, facts, reasoning_only, asked_at,
              skipped_at) on quiz_items to authenticated;
grant select (id, quiz_item_id, answer, confidence, answered_at) on quiz_answers to authenticated;
grant select (id, answer_id, mechanism, direction, evidence, alternative, calibration, mechanism_reason,
              direction_reason, evidence_reason, alternative_reason, calibration_reason, lesson, lesson_keepable,
              model, graded_at) on quiz_grades to authenticated;
grant select (id, kind, origin, text, change_my_mind, check_by, status, source_message_id, source_grade_id,
              supersedes, created_at, retired_at) on chat_memories to authenticated;
grant update (status) on chat_memories to authenticated;

-- ============================================================ Helpers (internal: no browser grant)
-- The span rule (chat_remember; the route uses the same, web/fixtures/span-vectors.json): curly quotes become
-- straight, every run of space, tab, newline, carriage return, form feed or vertical tab becomes one space, then
-- the ends are trimmed. Case is kept; no Unicode normalisation.
create or replace function chat_norm(p text) returns text
language sql immutable set search_path = '' as $$
    select btrim(regexp_replace(translate(coalesce(p, ''), '‘’“”', '''''""'), '[ \t\n\r\f\v]+', ' ', 'g'), ' ')
$$;
revoke execute on function chat_norm(text) from public, anon, authenticated;

-- Whether a character is a letter or a decimal digit (Unicode general category L* or Nd), by ICU, whatever the
-- database's LC_CTYPE: the [[:alnum:]] class follows the collation, and under a plain "C" ctype no accented letter
-- would count. 'é' and '中' are; '½', '²' and 'Ⅻ' (No, Nl) are not, nor '_'. The span vectors hold the rule
-- (web/fixtures/span-vectors.json); the Python and TypeScript mirrors follow them, not their own isalnum. The same
-- pinned collation makes chat_lesson_ok's \m and \M word boundaries the same on every host.
create or replace function chat_is_word(ch text) returns boolean
language sql immutable set search_path = '' as $$
    select ch collate "und-x-icu" ~ '^[[:alnum:]]$'
$$;
revoke execute on function chat_is_word(text) from public, anon, authenticated;

-- Whether p_span (normalised, not empty) occurs in p_msg (normalised) starting and ending on word boundaries: the
-- character before it and the one after it are not letters or digits (chat_is_word) where the span's own first or
-- last character is one ("rates will rise" is in "the rates will rise." but "ates will ris" is not).
create or replace function chat_span_ok(p_span text, p_msg text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
    n integer := char_length(p_span);
    pos integer := 0;
    p integer;
    before text;
    after text;
begin
    if p_span is null or p_msg is null or n = 0 then
        return false;
    end if;
    loop
        p := strpos(substr(p_msg, pos + 1), p_span);
        exit when p = 0;
        pos := pos + p;                                   -- 1-based start in p_msg
        before := case when pos = 1 then '' else substr(p_msg, pos - 1, 1) end;
        after := substr(p_msg, pos + n, 1);
        if (before = '' or not public.chat_is_word(before) or not public.chat_is_word(left(p_span, 1)))
           and (after = '' or not public.chat_is_word(after) or not public.chat_is_word(right(p_span, 1))) then
            return true;
        end if;
    end loop;
    return false;
end $$;
revoke execute on function chat_span_ok(text, text) from public, anon, authenticated;

create or replace function chat_lesson_ok(p text) returns boolean
language sql immutable set search_path = '' as $$
    select p is not null
       and char_length(btrim(p)) between 1 and 300
       and position('://' in p) = 0 and position('www.' in lower(p)) = 0
       and p !~ '[<>]'
       and p collate "und-x-icu" !~* '\m[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\M'
$$;
revoke execute on function chat_lesson_ok(text) from public, anon, authenticated;

-- Chat spend from p_from to p_to: settled and released rows at their cost, and a reservation at its estimate
-- unless a row from p_window on closes it (store.morning_effective's rule; p_window = '-infinity' reads them all).
create or replace function chat_spent(p_from timestamptz, p_to timestamptz, p_window timestamptz) returns numeric
language sql stable set search_path = '' as $$
    select coalesce(sum(u.cost_usd), 0)
    from public.chat_usage u
    where u.at >= p_from and u.at < p_to
      and not (u.kind = 'reserved' and exists (
          select 1 from public.chat_usage c where c.reservation = u.id and c.at >= p_window))
$$;
revoke execute on function chat_spent(timestamptz, timestamptz, timestamptz) from public, anon, authenticated;

-- The month-to-date spend every guard reads, as Python's store.total_month_spend (PgStore) computes it, for the
-- UTC month of p_at. A parity test holds the two equal on one database seeded with every shape.
--   briefs.usage: per row, the entries less each reservation a later entry in the same row settles; those that ran
--     this month, summed and rounded to 6 places per row (month_spend).
--   research ledger: the same rows' cases/episodes entries this month (research_ledger), against the research
--     tables' own cost this month (research_spend); the larger counts (total_spend).
--   morning_usage and chat_usage: rows from 40 days before the month read, a reservation counted until a row closes
--     it, this month's summed and rounded (morning_spend, chat_spend).
-- A naive timestamp in a usage entry is read as UTC (pd.Timestamp's rule), hence the function's timezone.
create or replace function month_spend_usd(p_at timestamptz) returns numeric
language plpgsql stable set search_path = '' set timezone = 'UTC' as $$
declare
    m_start timestamptz := date_trunc('month', p_at);
    m_end timestamptz := date_trunc('month', p_at) + interval '1 month';
    win timestamptz := date_trunc('month', p_at) - interval '40 days';
    ledger numeric;
    ledger_research numeric;
    tables numeric;
    morning numeric;
    chat numeric;
begin
    with rows as (
        select b.date as row_id, b.usage from public.briefs b
        where b.usage is not null and jsonb_typeof(b.usage) = 'array'
    ), ent as (
        select r.row_id, e from rows r, jsonb_array_elements(r.usage) e
    ), settled as (
        select row_id, e ->> 'settles' as rid from ent
        where jsonb_typeof(e -> 'settles') = 'string' and e ->> 'settles' <> ''
    ), eff as (
        select ent.row_id, ent.e from ent
        where not (jsonb_typeof(e -> 'reservation') = 'string' and e ->> 'reservation' <> ''
                   and exists (select 1 from settled s where s.row_id = ent.row_id and s.rid = e ->> 'reservation'))
    ), this_month as (
        select row_id, e,
               case jsonb_typeof(e -> 'cost_usd') when 'number' then (e ->> 'cost_usd')::numeric
                                                  when 'string' then (e ->> 'cost_usd')::numeric
                                                  else 0 end as cost
        from eff
        where jsonb_typeof(e -> 'at') = 'string' and e ->> 'at' <> ''
          and (e ->> 'at')::timestamptz >= m_start and (e ->> 'at')::timestamptz < m_end
    ), per_row as (
        select round(sum(cost), 6) as c from this_month group by row_id
    )
    select coalesce(round((select sum(c) from per_row), 6), 0),
           coalesce((select sum(cost) from this_month where e ->> 'run' in ('cases', 'episodes')), 0)
    into ledger, ledger_research;

    select round(
        coalesce((select sum(cost_usd) from public.case_studies where researched_at >= m_start and researched_at < m_end), 0)
        + coalesce((select sum(cost_usd) from public.episodes where researched_at >= m_start and researched_at < m_end), 0)
        + coalesce((select sum(cost_usd) from public.analogies where researched_at >= m_start and researched_at < m_end), 0),
        6) into tables;

    select round(coalesce(sum(u.cost_usd), 0), 6) into morning
    from public.morning_usage u
    where u.at >= m_start and u.at < m_end
      and not (u.kind = 'reserved' and exists (
          select 1 from public.morning_usage c where c.reservation = u.id and c.at >= win));

    chat := round(public.chat_spent(m_start, m_end, win), 6);

    return round(ledger + morning + chat + greatest(0, tables - ledger_research), 6);
end $$;
comment on function month_spend_usd(timestamptz) is
    'Month-to-date spend over every writer (store.total_month_spend in SQL). Internal: no browser grant.';
revoke execute on function month_spend_usd(timestamptz) from public, anon, authenticated;

-- ============================================================ The page's functions (authenticated only)
create or replace function chat_limits() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if (select auth.uid()) is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    return jsonb_build_object('ok', true) || (public.chat_constants() - 'advisory_key');
end $$;

-- The New York day and UTC month around now(), and the spend in each (open reservations at their estimate).
create or replace function chat_spend() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    k jsonb := public.chat_constants();
    ny date := (now() at time zone 'America/New_York')::date;
    d0 timestamptz := ny::timestamp at time zone 'America/New_York';
    d1 timestamptz := (ny + 1)::timestamp at time zone 'America/New_York';
    m0 timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
    m1 timestamptz := (date_trunc('month', now() at time zone 'UTC') + interval '1 month') at time zone 'UTC';
begin
    if (select auth.uid()) is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    return jsonb_build_object(
        'ok', true,
        'day_usd', public.chat_spent(d0, d1, '-infinity'),
        'month_usd', public.chat_spent(m0, m1, '-infinity'),
        'guard_month_usd', public.month_spend_usd(now()),
        'day_cap_usd', k -> 'day_usd', 'month_cap_usd', k -> 'month_usd', 'month_guard_usd', k -> 'month_guard_usd',
        'day_resets_at', d1, 'month_resets_at', m1);
end $$;

-- Before every model request. p_purpose 'chat' (p_item null) or 'grade' (p_item: an answered, ungraded, unskipped
-- quiz item, in its own thread). Refusals: not_owner, bad_args, unknown_thread, archived (the thread is archived),
-- over_call_max, quiz_open (a 'chat' request while any quiz is open), not_gradable, day_cap, month_cap, month_guard
-- (with resets_at).
create or replace function chat_reserve(p_thread uuid, p_estimate_usd numeric, p_purpose text default 'chat',
                                        p_item uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    k jsonb := public.chat_constants();
    me uuid := (select auth.uid());
    est numeric;
    ny date;
    d0 timestamptz; d1 timestamptz; m0 timestamptz; m1 timestamptz;
    day_spent numeric; month_spent numeric; guard_spent numeric;
    q public.quiz_items%rowtype;
    rid uuid;
    arch timestamptz;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    if p_thread is null or p_estimate_usd is null or p_estimate_usd in ('NaN', 'Infinity', '-Infinity')
       or p_purpose is null or p_purpose not in ('chat', 'grade')
       or (p_purpose = 'chat' and p_item is not null) or (p_purpose = 'grade' and p_item is null) then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    est := round(p_estimate_usd, 6);
    if est <= 0 then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    if est > (k ->> 'call_max_usd')::numeric then
        return jsonb_build_object('ok', false, 'reason', 'over_call_max', 'resets_at', null);
    end if;

    perform pg_advisory_xact_lock((k ->> 'advisory_key')::bigint);

    select t.archived_at into arch from public.chat_threads t where t.id = p_thread and t.user_id = me;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_thread');
    end if;
    if arch is not null then
        return jsonb_build_object('ok', false, 'reason', 'archived');
    end if;
    if p_purpose = 'chat' then
        if exists (select 1 from public.quiz_items i
                   where i.user_id = me and i.skipped_at is null
                     and not exists (select 1 from public.quiz_answers a where a.quiz_item_id = i.id)) then
            return jsonb_build_object('ok', false, 'reason', 'quiz_open', 'resets_at', null);
        end if;
    else
        select * into q from public.quiz_items i where i.id = p_item and i.user_id = me;
        if not found or q.thread_id <> p_thread or q.skipped_at is not null
           or not exists (select 1 from public.quiz_answers a where a.quiz_item_id = q.id)
           or exists (select 1 from public.quiz_answers a join public.quiz_grades g on g.answer_id = a.id
                      where a.quiz_item_id = q.id) then
            return jsonb_build_object('ok', false, 'reason', 'not_gradable');
        end if;
    end if;

    ny := (now() at time zone 'America/New_York')::date;
    d0 := ny::timestamp at time zone 'America/New_York';
    d1 := (ny + 1)::timestamp at time zone 'America/New_York';
    m0 := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
    m1 := (date_trunc('month', now() at time zone 'UTC') + interval '1 month') at time zone 'UTC';
    day_spent := public.chat_spent(d0, d1, '-infinity');
    month_spent := public.chat_spent(m0, m1, '-infinity');
    guard_spent := public.month_spend_usd(now());
    if day_spent + est > (k ->> 'day_usd')::numeric then
        return jsonb_build_object('ok', false, 'reason', 'day_cap', 'resets_at', d1);
    end if;
    if month_spent + est > (k ->> 'month_usd')::numeric then
        return jsonb_build_object('ok', false, 'reason', 'month_cap', 'resets_at', m1);
    end if;
    if guard_spent + est > (k ->> 'month_guard_usd')::numeric then
        return jsonb_build_object('ok', false, 'reason', 'month_guard', 'resets_at', m1);
    end if;

    insert into public.chat_usage (user_id, kind, purpose, thread_id, item_id, cost_usd)
    values (me, 'reserved', p_purpose, p_thread, p_item, est)
    returning id into rid;
    return jsonb_build_object(
        'ok', true, 'reservation', rid,
        'remaining_day_usd', (k ->> 'day_usd')::numeric - day_spent - est,
        'remaining_month_usd', least((k ->> 'month_usd')::numeric - month_spent,
                                     (k ->> 'month_guard_usd')::numeric - guard_spent) - est);
end $$;

-- At message_stop, with the final usage (p_opened true): settled at p_cost_usd, the model's priced row only
-- (model_not_priced otherwise, and the reservation stays open). p_opened false: the request never reached the
-- model; released at 0. A request that opened and did not finish is never settled: no call.
-- Refusals: not_owner, unknown_reservation, already_closed, bad_args, model_not_priced.
create or replace function chat_settle(p_reservation uuid, p_opened boolean, p_cost_usd numeric, p_model text,
                                       p_input_tokens integer, p_output_tokens integer,
                                       p_cache_read_tokens integer, p_cache_write_tokens integer,
                                       p_round integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    k jsonb := public.chat_constants();
    me uuid := (select auth.uid());
    r public.chat_usage%rowtype;
    cost numeric;
    big constant integer := 10000000;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    if p_reservation is null or p_opened is null then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    perform pg_advisory_xact_lock((k ->> 'advisory_key')::bigint);
    select * into r from public.chat_usage u where u.id = p_reservation and u.user_id = me and u.kind = 'reserved';
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_reservation');
    end if;
    if exists (select 1 from public.chat_usage c where c.reservation = r.id) then
        return jsonb_build_object('ok', false, 'reason', 'already_closed');
    end if;
    if not p_opened then
        if coalesce(p_cost_usd, 0) <> 0 then
            return jsonb_build_object('ok', false, 'reason', 'bad_args');
        end if;
        insert into public.chat_usage (user_id, kind, thread_id, item_id, reservation, cost_usd)
        values (me, 'released', r.thread_id, r.item_id, r.id, 0);
        return jsonb_build_object('ok', true, 'kind', 'released', 'over_estimate', false);
    end if;
    if p_cost_usd is null or p_cost_usd in ('NaN', 'Infinity', '-Infinity') or p_cost_usd < 0 or p_cost_usd > 100
       or p_round is null or p_round < 1 or p_round > (k ->> 'max_rounds')::integer
       or p_model is null
       or p_input_tokens is null or p_input_tokens not between 0 and big
       or p_output_tokens is null or p_output_tokens not between 0 and big
       or p_cache_read_tokens is null or p_cache_read_tokens not between 0 and big
       or p_cache_write_tokens is null or p_cache_write_tokens not between 0 and big then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    if p_model <> k ->> 'model' then
        return jsonb_build_object('ok', false, 'reason', 'model_not_priced');
    end if;
    cost := round(p_cost_usd, 6);
    insert into public.chat_usage (user_id, kind, thread_id, item_id, reservation, cost_usd, model, input_tokens,
                                   output_tokens, cache_read_tokens, cache_write_tokens, round, entry)
    values (me, 'settled', r.thread_id, r.item_id, r.id, cost, p_model, p_input_tokens, p_output_tokens,
            p_cache_read_tokens, p_cache_write_tokens, p_round,
            jsonb_build_object('estimate_usd', r.cost_usd, 'over_estimate', cost > r.cost_usd));
    return jsonb_build_object('ok', true, 'kind', 'settled', 'over_estimate', cost > r.cost_usd);
end $$;

-- A message, in order. Refusals: not_owner, unknown_thread, archived (the thread is archived), bad_args,
-- context_exists.
create or replace function chat_append(p_thread uuid, p_role text, p_text text, p_content jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    n integer;
    mid uuid;
    arch timestamptz;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    if p_thread is null or p_role is null or p_role not in ('user', 'assistant', 'tool', 'context')
       or (p_role = 'user' and (p_text is null or char_length(btrim(p_text)) < 1 or char_length(p_text) > 8000
                                or p_content is not null))
       or (p_role = 'assistant' and (p_text is null or char_length(p_text) > 200000 or p_content is null
                                     or jsonb_typeof(p_content) <> 'array' or char_length(p_content::text) > 200000))
       or (p_role = 'tool' and (p_text is not null or p_content is null or jsonb_typeof(p_content) <> 'array'
                                or char_length(p_content::text) > 32000))
       or (p_role = 'context' and (p_text is not null or p_content is null
                                   or jsonb_typeof(p_content) not in ('object', 'array')
                                   or char_length(p_content::text) > 16000)) then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    select t.archived_at into arch from public.chat_threads t where t.id = p_thread and t.user_id = me for update;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_thread');
    end if;
    if arch is not null then                              -- the row lock above orders it with an archive
        return jsonb_build_object('ok', false, 'reason', 'archived');
    end if;
    select coalesce(max(m.seq), 0) + 1 into n from public.chat_messages m where m.thread_id = p_thread;
    if p_role = 'context' and n > 1 then
        if exists (select 1 from public.chat_messages m where m.thread_id = p_thread and m.role = 'context') then
            return jsonb_build_object('ok', false, 'reason', 'context_exists');
        end if;
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    insert into public.chat_messages (thread_id, user_id, seq, role, text, content)
    values (p_thread, me, n, p_role, p_text, p_content)
    returning id into mid;
    return jsonb_build_object('ok', true, 'message', mid, 'seq', n);
end $$;

-- An assistant message's marks, once. Refusals: not_owner, unknown_message, not_assistant, already_marked, bad_args.
create or replace function chat_mark(p_message uuid, p_marks jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    m public.chat_messages%rowtype;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    select * into m from public.chat_messages x where x.id = p_message and x.user_id = me for update;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_message');
    end if;
    if m.role <> 'assistant' then
        return jsonb_build_object('ok', false, 'reason', 'not_assistant');
    end if;
    if m.marks is not null then
        return jsonb_build_object('ok', false, 'reason', 'already_marked');
    end if;
    if p_marks is null or jsonb_typeof(p_marks) <> 'object' or char_length(p_marks::text) > 16000 then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    update public.chat_messages set marks = p_marks, marked_at = now() where id = p_message;
    return jsonb_build_object('ok', true);
end $$;

-- The open quiz, if any: asked, neither answered nor skipped.
create or replace function chat_open_quiz() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    q public.quiz_items%rowtype;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    select * into q from public.quiz_items i
    where i.user_id = me and i.skipped_at is null
      and not exists (select 1 from public.quiz_answers a where a.quiz_item_id = i.id)
    order by i.asked_at desc limit 1;
    if not found then
        return jsonb_build_object('ok', true, 'open', false);
    end if;
    return jsonb_build_object('ok', true, 'open', true, 'item', q.id, 'thread', q.thread_id,
                              'subject_kind', q.subject_kind, 'subject_key', q.subject_key,
                              'subject_date', q.subject_date, 'reasoning_only', q.reasoning_only,
                              'asked_at', q.asked_at);
end $$;

-- A quiz question, in a fresh thread of its own, stored before it is shown (no model call: the route's template
-- and the facts it read). p_title: the quiz thread's title, written by the route (1 to 200 characters, not blank),
-- so no raw subject key (a view's is a memory id) is ever shown as one. p_reasoning_only: no stored cause to mark
-- mechanism and direction against (always true for a view; false there is bad_args). The subject key is not
-- checked against anything stored. Refusals: not_owner, bad_args, chat_busy (a 'chat' reservation from the
-- last 90 s is still open), quiz_open (another quiz is open), already_asked (the subject was asked or skipped
-- before).
create or replace function quiz_ask(p_subject_kind text, p_subject_key text, p_subject_date date, p_question text,
                                    p_title text, p_reasoning_only boolean, p_facts jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    k jsonb := public.chat_constants();
    me uuid := (select auth.uid());
    tid uuid;
    q public.quiz_items%rowtype;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    if p_subject_kind is null or p_subject_kind not in ('day', 'view', 'event')
       or p_subject_key is null or char_length(p_subject_key) not between 1 and 200
       or p_subject_date is null
       or p_question is null or char_length(btrim(p_question)) < 1 or char_length(p_question) > 4000
       or (p_facts is not null and (jsonb_typeof(p_facts) <> 'object' or char_length(p_facts::text) > 16000))
       or p_title is null or char_length(btrim(p_title)) < 1 or char_length(p_title) > 200
       or p_reasoning_only is null or (p_subject_kind = 'view' and not p_reasoning_only) then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    perform pg_advisory_xact_lock((k ->> 'advisory_key')::bigint);
    if exists (select 1 from public.chat_usage u
               where u.user_id = me and u.kind = 'reserved' and u.purpose = 'chat'
                 and u.at > now() - make_interval(secs => (k ->> 'quiz_busy_seconds')::integer)
                 and not exists (select 1 from public.chat_usage c where c.reservation = u.id)) then
        return jsonb_build_object('ok', false, 'reason', 'chat_busy');
    end if;
    if exists (select 1 from public.quiz_items i
               where i.user_id = me and i.skipped_at is null
                 and not exists (select 1 from public.quiz_answers a where a.quiz_item_id = i.id)) then
        return jsonb_build_object('ok', false, 'reason', 'quiz_open');
    end if;
    if exists (select 1 from public.quiz_items i
               where i.user_id = me and i.subject_kind = p_subject_kind and i.subject_key = p_subject_key) then
        return jsonb_build_object('ok', false, 'reason', 'already_asked');
    end if;
    insert into public.chat_threads (user_id, title) values (me, p_title)
    returning id into tid;
    insert into public.quiz_items (user_id, thread_id, subject_kind, subject_key, subject_date, question, facts,
                                   reasoning_only)
    values (me, tid, p_subject_kind, p_subject_key, p_subject_date, p_question, p_facts, p_reasoning_only)
    returning * into q;
    return jsonb_build_object('ok', true, 'item', q.id, 'thread', tid, 'asked_at', q.asked_at);
end $$;

-- Refusals: not_owner, unknown_item, already_answered, already_skipped.
create or replace function quiz_skip(p_item uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    q public.quiz_items%rowtype;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    select * into q from public.quiz_items i where i.id = p_item and i.user_id = me for update;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_item');
    end if;
    if exists (select 1 from public.quiz_answers a where a.quiz_item_id = q.id) then
        return jsonb_build_object('ok', false, 'reason', 'already_answered');
    end if;
    if q.skipped_at is not null then
        return jsonb_build_object('ok', false, 'reason', 'already_skipped');
    end if;
    update public.quiz_items set skipped_at = now() where id = q.id returning * into q;
    return jsonb_build_object('ok', true, 'skipped_at', q.skipped_at);
end $$;

-- One answer per item, never edited. Refusals: not_owner, unknown_item, skipped, already_answered, bad_args.
create or replace function quiz_answer(p_item uuid, p_answer text, p_confidence integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    q public.quiz_items%rowtype;
    a public.quiz_answers%rowtype;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    select * into q from public.quiz_items i where i.id = p_item and i.user_id = me for update;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_item');
    end if;
    if q.skipped_at is not null then
        return jsonb_build_object('ok', false, 'reason', 'skipped');
    end if;
    if exists (select 1 from public.quiz_answers x where x.quiz_item_id = q.id) then
        return jsonb_build_object('ok', false, 'reason', 'already_answered');
    end if;
    if p_answer is null or char_length(btrim(p_answer)) < 1 or char_length(p_answer) > 4000
       or p_confidence is null or p_confidence not between 0 and 100 then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    insert into public.quiz_answers (quiz_item_id, user_id, answer, confidence)
    values (q.id, me, p_answer, p_confidence) returning * into a;
    return jsonb_build_object('ok', true, 'answer', a.id, 'answered_at', a.answered_at);
end $$;

-- One grade per answer, never edited. keepable: p_lesson_keepable (the route's figure check against the grade
-- call's tool results) and the lesson is clean (chat_lesson_ok). A lesson that is not clean is dropped, never the
-- grade: the scores are stored with lesson null and keepable false, and the answer says lesson_dropped, since the
-- grading call is already paid for and refusing the row would make the route pay for it again.
-- p_mechanism and p_direction: both null on a reasoning-only item ("not graded"), both 0 to 2 otherwise; anything
-- else is grade_shape. p_reasons: an object with exactly the keys mechanism, direction, evidence, alternative and
-- calibration, each null or a string (any other shape is bad_args). A reason that is not clean (chat_lesson_ok),
-- longer than 140 characters, or given for a mark not graded (mechanism or direction on a reasoning-only item) is
-- dropped to null, never the grade, and named in reasons_dropped; the row's CHECKs are the backstop.
-- Refusals: not_owner, no_answer, skipped, already_graded, bad_args, grade_shape.
create or replace function quiz_grade(p_answer uuid, p_mechanism integer, p_direction integer, p_evidence integer,
                                      p_alternative integer, p_calibration integer, p_reasons jsonb, p_lesson text,
                                      p_lesson_keepable boolean, p_model text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    a public.quiz_answers%rowtype;
    g public.quiz_grades%rowtype;
    ro boolean;
    clean boolean;
    keep boolean;
    marks constant text[] := array['mechanism', 'direction', 'evidence', 'alternative', 'calibration'];
    m text;
    r text;
    kept jsonb := '{}';
    dropped jsonb := '[]';
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    select * into a from public.quiz_answers x where x.id = p_answer and x.user_id = me for update;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'no_answer');
    end if;
    select i.reasoning_only into ro from public.quiz_items i where i.id = a.quiz_item_id;
    if exists (select 1 from public.quiz_items i where i.id = a.quiz_item_id and i.skipped_at is not null) then
        return jsonb_build_object('ok', false, 'reason', 'skipped');
    end if;
    if exists (select 1 from public.quiz_grades x where x.answer_id = a.id) then
        return jsonb_build_object('ok', false, 'reason', 'already_graded');
    end if;
    if (p_mechanism is not null and p_mechanism not between 0 and 2)
       or (p_direction is not null and p_direction not between 0 and 2)
       or p_evidence is null or p_evidence not between 0 and 2 or p_alternative is null
       or p_alternative not between 0 and 2 or p_calibration is null or p_calibration not between 0 and 2
       or p_lesson_keepable is null or p_model is null or char_length(p_model) not between 1 and 100
       or p_reasons is null or jsonb_typeof(p_reasons) <> 'object'
       or (select coalesce(array_agg(k order by k), '{}') from jsonb_object_keys(p_reasons) k)
          <> array['alternative', 'calibration', 'direction', 'evidence', 'mechanism']
       or exists (select 1 from jsonb_each(p_reasons) e where jsonb_typeof(e.value) not in ('null', 'string')) then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    if (ro and (p_mechanism is not null or p_direction is not null))
       or (not ro and (p_mechanism is null or p_direction is null)) then
        return jsonb_build_object('ok', false, 'reason', 'grade_shape');
    end if;
    foreach m in array marks loop
        r := p_reasons ->> m;
        if r is not null and (not (public.chat_lesson_ok(r) and char_length(btrim(r)) <= 140)
                              or (ro and m in ('mechanism', 'direction'))) then
            dropped := dropped || to_jsonb(m);
            r := null;
        end if;
        kept := kept || jsonb_build_object(m, r);
    end loop;
    clean := p_lesson is not null and public.chat_lesson_ok(p_lesson);
    keep := p_lesson_keepable and clean;
    insert into public.quiz_grades (answer_id, user_id, mechanism, direction, evidence, alternative, calibration,
                                    mechanism_reason, direction_reason, evidence_reason, alternative_reason,
                                    calibration_reason, lesson, lesson_keepable, model)
    values (a.id, me, p_mechanism, p_direction, p_evidence, p_alternative, p_calibration,
            kept ->> 'mechanism', kept ->> 'direction', kept ->> 'evidence', kept ->> 'alternative',
            kept ->> 'calibration', case when clean then p_lesson end, keep, p_model)
    returning * into g;
    return jsonb_build_object('ok', true, 'grade', g.id, 'graded_at', g.graded_at, 'keepable', keep,
                              'lesson_dropped', p_lesson is not null and not clean, 'reasons_dropped', dropped);
end $$;

-- Remember the owner's own words. p_text (and p_change_my_mind, when given) must each be, after chat_norm, 12 to
-- 300 characters and a span of the owner's typed words on word boundaries: p_text of the source message itself
-- (a 'user' row of the caller), p_change_my_mind of any 'user' row in the same thread. The stored text is the
-- normalised span. p_supersedes: an active memory of the same kind, retired in the same call.
-- Refusals: not_owner, unknown_message, not_owner_words, bad_args.
create or replace function chat_remember(p_kind text, p_text text, p_change_my_mind text, p_check_by date,
                                         p_source_message uuid, p_supersedes uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    m public.chat_messages%rowtype;
    t text := public.chat_norm(p_text);
    c text := case when p_change_my_mind is null then null else public.chat_norm(p_change_my_mind) end;
    old public.chat_memories%rowtype;
    mid uuid;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    if p_kind is null or p_kind not in ('view', 'profile') or p_source_message is null
       or char_length(t) not between 12 and 300
       or (c is not null and char_length(c) not between 12 and 300)
       or (p_kind <> 'view' and (c is not null or p_check_by is not null)) then
        return jsonb_build_object('ok', false, 'reason', 'bad_args');
    end if;
    select * into m from public.chat_messages x where x.id = p_source_message and x.user_id = me;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_message');
    end if;
    if m.role <> 'user' or not public.chat_span_ok(t, public.chat_norm(m.text)) then
        return jsonb_build_object('ok', false, 'reason', 'not_owner_words');
    end if;
    if c is not null and not exists (
        select 1 from public.chat_messages x
        where x.thread_id = m.thread_id and x.user_id = me and x.role = 'user'
          and public.chat_span_ok(c, public.chat_norm(x.text))) then
        return jsonb_build_object('ok', false, 'reason', 'not_owner_words');
    end if;
    if p_supersedes is not null then
        select * into old from public.chat_memories x where x.id = p_supersedes and x.user_id = me for update;
        if not found or old.status <> 'active' or old.kind <> p_kind then
            return jsonb_build_object('ok', false, 'reason', 'bad_args');
        end if;
        update public.chat_memories set status = 'retired' where id = old.id;
    end if;
    insert into public.chat_memories (user_id, kind, origin, text, change_my_mind, check_by, source_message_id,
                                      supersedes)
    values (me, p_kind, 'owner_words', t, c, p_check_by, m.id, p_supersedes)
    returning id into mid;
    return jsonb_build_object('ok', true, 'memory', mid);
end $$;

-- Keep a graded quiz's lesson as a memory. The browser sends the grade's id only; the text is the grade's.
-- Refusals: not_owner, unknown_grade, not_keepable, already_kept.
create or replace function chat_keep_lesson(p_grade uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    me uuid := (select auth.uid());
    g public.quiz_grades%rowtype;
    mid uuid;
begin
    if me is null or (select public.my_access()) <> 'owner' then
        return jsonb_build_object('ok', false, 'reason', 'not_owner');
    end if;
    select * into g from public.quiz_grades x where x.id = p_grade and x.user_id = me for update;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'unknown_grade');
    end if;
    if not g.lesson_keepable or g.lesson is null or not public.chat_lesson_ok(g.lesson) then
        return jsonb_build_object('ok', false, 'reason', 'not_keepable');
    end if;
    if exists (select 1 from public.chat_memories x where x.source_grade_id = g.id) then
        return jsonb_build_object('ok', false, 'reason', 'already_kept');
    end if;
    insert into public.chat_memories (user_id, kind, origin, text, source_grade_id)
    values (me, 'lesson', 'tutor', g.lesson, g.id)
    returning id into mid;
    return jsonb_build_object('ok', true, 'memory', mid);
end $$;

do $$
declare f text;
begin
    foreach f in array array[
        'chat_limits()', 'chat_spend()', 'chat_reserve(uuid, numeric, text, uuid)',
        'chat_settle(uuid, boolean, numeric, text, integer, integer, integer, integer, integer)',
        'chat_append(uuid, text, text, jsonb)', 'chat_mark(uuid, jsonb)', 'chat_open_quiz()',
        'quiz_ask(text, text, date, text, text, boolean, jsonb)', 'quiz_skip(uuid)', 'quiz_answer(uuid, text, integer)',
        'quiz_grade(uuid, integer, integer, integer, integer, integer, jsonb, text, boolean, text)',
        'chat_remember(text, text, text, date, uuid, uuid)', 'chat_keep_lesson(uuid)'
    ] loop
        execute format('revoke execute on function %s from public, anon', f);
        execute format('grant execute on function %s to authenticated', f);
    end loop;
end $$;
