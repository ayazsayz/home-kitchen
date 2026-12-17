-- Migration 023: plans, limits and features (Phase 3, step 1).
--  - plans: price (monthly / yearly), limits (branches, staff, orders per month, menu items; empty = no limit)
--    and features (which extra screens the plan includes).
--  - every restaurant has a plan, an optional trial end date and a billing cycle.
--  - limits are enforced in the database: adding a branch, an active staff login or a dish beyond the plan fails
--    with a message starting "PLAN_LIMIT:"; orders beyond the month's limit are refused the same way.
-- Run once in Supabase → SQL Editor, after 022. Safe to run twice.

create table if not exists plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9-]{2,30}$'),
  name text not null,
  price_monthly numeric(10,2) not null default 0,
  price_yearly numeric(10,2) not null default 0,
  currency text not null default 'PKR',
  max_branches int,          -- null = no limit
  max_staff int,             -- active staff logins
  max_orders_month int,      -- orders per calendar month (restaurant time zone)
  max_menu_items int,
  features text[] not null default '{}',
  sort int not null default 0,
  active boolean not null default true,  -- offered for new restaurants
  created_at timestamptz not null default now()
);
alter table plans enable row level security;
drop policy if exists "signed in read plans" on plans;
create policy "signed in read plans" on plans for select to authenticated using (true);

-- Starter plans (edit them in the platform portal). Features: see src/lib/plans.ts.
insert into plans (code, name, price_monthly, price_yearly, max_branches, max_staff, max_orders_month, max_menu_items, features, sort) values
  ('basic', 'Basic', 4999, 49990, 1, 5, 1500, 80, '{customers,reviews}', 1),
  ('pro', 'Pro', 9999, 99990, 3, 20, 6000, 300, '{customers,reviews,promos,sales,expenses,stock,foodpanda,excel,offline}', 2),
  ('business', 'Business', 19999, 199990, null, null, null, null, '{customers,reviews,promos,sales,expenses,stock,foodpanda,excel,offline}', 3)
on conflict (code) do nothing;

alter table restaurants add column if not exists plan_id uuid references plans(id);
alter table restaurants add column if not exists trial_ends_at timestamptz;
alter table restaurants add column if not exists billing_cycle text not null default 'monthly' check (billing_cycle in ('monthly', 'yearly'));
-- existing restaurants keep everything they have today
update restaurants set plan_id = (select id from plans where code = 'business') where plan_id is null;

-- ============================================================== limits
create or replace function public.plan_of(rid uuid) returns plans
  language sql stable security definer set search_path = public
as $$ select p.* from restaurants r join plans p on p.id = r.plan_id where r.id = rid $$;

create or replace function public.enforce_plan_limit() returns trigger
  language plpgsql security definer set search_path = public
as $$
declare p plans; n int; tz text;
begin
  p := public.plan_of(new.restaurant_id);
  if p.id is null then return new; end if;
  if tg_table_name = 'branches' then
    if p.max_branches is not null and new.active and (tg_op = 'INSERT' or not old.active) then
      select count(*) into n from branches where restaurant_id = new.restaurant_id and active and id <> new.id;
      if n >= p.max_branches then raise exception 'PLAN_LIMIT:branches:%', p.max_branches; end if;
    end if;
  elsif tg_table_name = 'staff' then
    if p.max_staff is not null and new.active and (tg_op = 'INSERT' or not old.active) then
      select count(*) into n from staff where restaurant_id = new.restaurant_id and active and user_id <> new.user_id;
      if n >= p.max_staff then raise exception 'PLAN_LIMIT:staff:%', p.max_staff; end if;
    end if;
  elsif tg_table_name = 'menu_items' then
    if p.max_menu_items is not null and tg_op = 'INSERT' then
      select count(*) into n from menu_items where restaurant_id = new.restaurant_id;
      if n >= p.max_menu_items then raise exception 'PLAN_LIMIT:menu_items:%', p.max_menu_items; end if;
    end if;
  elsif tg_table_name = 'orders' then
    if p.max_orders_month is not null and tg_op = 'INSERT' then
      select coalesce(timezone, 'Asia/Karachi') into tz from settings where restaurant_id = new.restaurant_id;
      select count(*) into n from orders
      where restaurant_id = new.restaurant_id
        and created_at >= (date_trunc('month', now() at time zone coalesce(tz, 'Asia/Karachi')) at time zone coalesce(tz, 'Asia/Karachi'));
      if n >= p.max_orders_month then raise exception 'PLAN_LIMIT:orders_month:%', p.max_orders_month; end if;
    end if;
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['branches', 'staff', 'menu_items', 'orders']
  loop
    execute format('drop trigger if exists %I on %I', t || '_plan_limit', t);
    execute format('create trigger %I before insert or update on %I for each row execute function public.enforce_plan_limit()', t || '_plan_limit', t);
  end loop;
end $$;

-- What a restaurant uses against its plan (portal list, the restaurant's Plan page).
create or replace function public.plan_usage(rid uuid) returns jsonb
  language plpgsql stable security definer set search_path = public
as $$
declare tz text;
begin
  -- only for the restaurant's own staff, platform admins, or the server
  if coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '') <> 'service_role'
     and not public.is_platform_admin()
     and not exists (select 1 from staff where user_id = auth.uid() and active and restaurant_id = rid) then
    return null;
  end if;
  select coalesce(timezone, 'Asia/Karachi') into tz from settings where restaurant_id = rid;
  tz := coalesce(tz, 'Asia/Karachi');
  return jsonb_build_object(
    'branches', (select count(*) from branches where restaurant_id = rid and active),
    'staff', (select count(*) from staff where restaurant_id = rid and active),
    'menu_items', (select count(*) from menu_items where restaurant_id = rid),
    'orders_month', (select count(*) from orders o where o.restaurant_id = rid
      and o.created_at >= (date_trunc('month', now() at time zone tz) at time zone tz))
  );
end $$;
revoke all on function public.plan_usage(uuid) from public, anon;
grant execute on function public.plan_usage(uuid) to authenticated, service_role;
