-- Migration 025: platform usage dashboard and announcements to restaurants.
--  - platform_daily(days): orders and sales per restaurant per day (in each restaurant's time zone), for the portal.
--  - announcements: messages from the platform shown on restaurants' staff screens, targeted by plan, restaurant and role.
--  - announcement_reads: who dismissed which announcement (also shows the portal how many have seen it).
-- Run once in Supabase → SQL Editor, after 024. Safe to run twice.

create or replace function public.platform_daily(days int default 30)
returns table (day date, restaurant_id uuid, orders bigint, sales numeric)
  language sql stable security definer set search_path = public
as $$
  select (o.created_at at time zone coalesce(s.timezone, 'Asia/Karachi'))::date as day, o.restaurant_id,
         count(*) as orders, coalesce(sum(o.total), 0) as sales
  from orders o
  left join settings s on s.restaurant_id = o.restaurant_id
  where o.created_at >= now() - make_interval(days => greatest(1, least(days, 366)))
    and o.status <> 'rejected'
  group by 1, 2
$$;
revoke all on function public.platform_daily(int) from public, anon, authenticated;
grant execute on function public.platform_daily(int) to service_role;

create table if not exists announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null default '',
  level text not null default 'info' check (level in ('info', 'warning', 'success')),
  -- who sees it: empty = everyone
  plan_ids uuid[] not null default '{}',
  restaurant_ids uuid[] not null default '{}',
  roles text[] not null default '{owner,manager}',
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  dismissible boolean not null default true,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists announcements_live on announcements (starts_at, ends_at);

create table if not exists announcement_reads (
  announcement_id uuid not null references announcements(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  restaurant_id uuid references restaurants(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (announcement_id, user_id)
);

-- only the server (service role) reads and writes these
alter table announcements enable row level security;
alter table announcement_reads enable row level security;
revoke all on announcements, announcement_reads from anon, authenticated;
