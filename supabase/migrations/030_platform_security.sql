-- Migration 030: two-step sign-in for platform users.
--  - platform_mfa: each platform user's authenticator-app secret (encrypted by the app), and one being set up.
--  - Only the server reads or writes it.
-- Run once in Supabase → SQL Editor, after 029. Safe to run twice.

create table if not exists platform_mfa (
  user_id uuid primary key references auth.users(id) on delete cascade,
  secret text,          -- encrypted; set once a code from the app has been confirmed
  pending text,         -- encrypted; being set up, not confirmed yet
  enabled_at timestamptz,
  last_step bigint not null default 0 -- last 30-second step used, so a code can't be used twice
);
alter table platform_mfa enable row level security;
revoke all on platform_mfa from anon, authenticated;
