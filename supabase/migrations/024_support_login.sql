-- Migration 024: platform admins can log in to a restaurant for support, and everything in the portal is logged.
--  - "Log in as restaurant" adds a temporary staff row for the platform admin (support_until = when it ends),
--    so every screen and security rule works exactly as for the restaurant's owner. Ending (or expiry) removes it.
--  - platform_audit: who did what in the portal (support visits, plan / status changes, new restaurants, plans).
--  - support rows don't count towards the plan's staff limit and aren't shown as staff.
-- Run once in Supabase → SQL Editor, after 023. Safe to run twice.

alter table staff add column if not exists support_until timestamptz;
alter table staff add column if not exists support_reason text;

create table if not exists platform_audit (
  id bigint generated always as identity primary key,
  admin_id uuid,
  admin_email text not null default '',
  action text not null,
  restaurant_id uuid references restaurants(id) on delete set null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists platform_audit_created on platform_audit (created_at desc);
create index if not exists platform_audit_restaurant on platform_audit (restaurant_id, created_at desc);
alter table platform_audit enable row level security;
drop policy if exists "platform admins read audit" on platform_audit;
create policy "platform admins read audit" on platform_audit for select to authenticated using (public.is_platform_admin());
-- written by the server only (service role); nobody can change or delete entries through the API
revoke insert, update, delete on platform_audit from anon, authenticated;

-- ============================================================== limits and usage ignore support logins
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
    if p.max_staff is not null and new.active and new.support_until is null and (tg_op = 'INSERT' or not old.active) then
      select count(*) into n from staff where restaurant_id = new.restaurant_id and active and support_until is null and user_id <> new.user_id;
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

create or replace function public.plan_usage(rid uuid) returns jsonb
  language plpgsql stable security definer set search_path = public
as $$
declare tz text;
begin
  if coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '') <> 'service_role'
     and not public.is_platform_admin()
     and not exists (select 1 from staff where user_id = auth.uid() and active and restaurant_id = rid) then
    return null;
  end if;
  select coalesce(timezone, 'Asia/Karachi') into tz from settings where restaurant_id = rid;
  tz := coalesce(tz, 'Asia/Karachi');
  return jsonb_build_object(
    'branches', (select count(*) from branches where restaurant_id = rid and active),
    'staff', (select count(*) from staff where restaurant_id = rid and active and support_until is null),
    'menu_items', (select count(*) from menu_items where restaurant_id = rid),
    'orders_month', (select count(*) from orders o where o.restaurant_id = rid
      and o.created_at >= (date_trunc('month', now() at time zone tz) at time zone tz))
  );
end $$;

-- an expired support login stops working in the database too, even before the app removes it
create or replace function public.has_role_in(rid uuid, roles text[]) returns boolean
  language sql stable security definer set search_path = public
as $$
  select exists (select 1 from staff where user_id = auth.uid() and active and restaurant_id = rid and role = any(roles)
                 and (support_until is null or support_until > now()))
$$;
