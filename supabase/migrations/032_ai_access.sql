-- Migration 032: the platform decides each restaurant's AI access.
--  - restaurants.ai_access: plan (follow the plan's "ai" feature, default) · on (AI whatever the plan) · off (no AI).
--  - restaurants.ai_limit: AI requests per month for this restaurant (empty = the plan's limit).
-- Run once in Supabase → SQL Editor, after 031. Safe to run twice.

alter table restaurants add column if not exists ai_access text not null default 'plan';
do $$ begin
  alter table restaurants add constraint restaurants_ai_access check (ai_access in ('plan', 'on', 'off'));
exception when duplicate_object then null; end $$;
alter table restaurants add column if not exists ai_limit int check (ai_limit is null or ai_limit >= 0);
