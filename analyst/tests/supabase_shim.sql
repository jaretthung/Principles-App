-- What Supabase provides that a plain Postgres lacks: the auth schema and roles.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
grant usage on schema public to authenticated;
grant usage on schema public to anon;
-- Supabase's defaults: both roles get every privilege on new tables. The
-- least-privilege migration has to take them back.
alter default privileges in schema public grant all on tables to anon, authenticated;
-- Supabase's auth.jwt(): the request's token claims.
create or replace function auth.jwt() returns jsonb language sql stable as
$$ select coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                   nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
-- Supabase's auth.users, the columns the policies read (the real table has many more).
create table if not exists auth.users (
    id                  uuid primary key,
    email               varchar(255),
    email_confirmed_at  timestamptz,
    is_anonymous        boolean not null default false,
    raw_user_meta_data  jsonb
);
