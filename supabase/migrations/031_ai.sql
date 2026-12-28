-- Migration 031: AI features.
--  - "ai" is a plan feature (Business gets it); plans.max_ai_month limits AI requests per restaurant per month
--    (empty = unlimited).
--  - ai_usage: one row per AI request (feature, model, tokens) — for limits, the portal's usage and costs.
--  - Only the server reads or writes ai_usage.
-- Run once in Supabase → SQL Editor, after 030. Safe to run twice.

alter table plans add column if not exists max_ai_month int check (max_ai_month is null or max_ai_month >= 0);
update plans set features = array_append(features, 'ai') where code = 'business' and not ('ai' = any(features));
update plans set max_ai_month = 1000 where code = 'business' and max_ai_month is null;

create table if not exists ai_usage (
  id bigint generated always as identity primary key,
  restaurant_id uuid references restaurants(id) on delete cascade,
  user_id uuid,
  feature text not null,
  model text not null default '',
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  ok boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_restaurant on ai_usage (restaurant_id, created_at desc);
alter table ai_usage enable row level security;
revoke all on ai_usage from anon, authenticated;
