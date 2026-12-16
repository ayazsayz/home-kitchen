-- Migration 020: multi-restaurant foundation (Phase 1, step 1 — database only).
--
-- Adds restaurants and branches, puts restaurant_id on every restaurant-owned table (branch_id on
-- orders, day closings, cash handovers and expenses), numbers orders per restaurant, and rewrites
-- the security rules so staff only ever see their own restaurant's data.
--
-- Backward compatible: the existing data becomes restaurant #1 (the default restaurant) with one
-- "Main" branch, and new rows that don't say which restaurant they belong to go to the signed-in
-- staff member's restaurant, or to the default restaurant. The current app keeps working unchanged.
--
-- Run once in Supabase → SQL Editor (UAT first). Safe to run twice.

-- ============================================================== restaurants & branches
create table if not exists restaurants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  name text not null,
  status text not null default 'active' check (status in ('trial', 'active', 'overdue', 'suspended', 'cancelled')),
  is_default boolean not null default false,
  next_order_no bigint not null default 1,
  created_at timestamptz not null default now()
);
create unique index if not exists restaurants_one_default on restaurants (is_default) where is_default;

create table if not exists branches (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  name text not null,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,40}$'),
  address text not null default '',
  phone text not null default '',
  is_main boolean not null default false,
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now(),
  unique (restaurant_id, slug)
);
create unique index if not exists branches_one_main on branches (restaurant_id) where is_main;

-- custom web addresses (e.g. order.burgerrack.pk) → restaurant
create table if not exists restaurant_domains (
  domain text primary key check (domain = lower(domain)),
  restaurant_id uuid not null references restaurants(id) on delete cascade
);

-- people who run the platform portal (you), not any one restaurant
create table if not exists platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- the existing restaurant becomes #1
insert into restaurants (slug, name, is_default, next_order_no)
select coalesce(nullif(left(trim(both '-' from lower(regexp_replace(s.name, '[^a-zA-Z0-9]+', '-', 'g'))), 40), ''), 'restaurant'),
       coalesce(nullif(trim(s.name), ''), 'Restaurant'), true,
       coalesce((select max(order_no) from orders), 0) + 1
from settings s where s.id = 1
  and not exists (select 1 from restaurants);
insert into branches (restaurant_id, name, slug, address, phone, is_main)
select r.id, 'Main', 'main', coalesce(s.address, ''), coalesce(s.phone, ''), true
from restaurants r cross join settings s
where r.is_default and s.id = 1 and not exists (select 1 from branches where restaurant_id = r.id);

-- ============================================================== restaurant_id everywhere
do $$
declare t text;
begin
  foreach t in array array['settings','categories','menu_items','delivery_zones','staff','orders','promo_codes','expenses',
    'reviews','customer_notes','blocked_phones','stock_items','stock_moves','suppliers','purchases','supplier_payments',
    'cash_handovers','day_closings']
  loop
    execute format('alter table %I add column if not exists restaurant_id uuid references restaurants(id) on delete cascade', t);
    execute format('update %I set restaurant_id = (select id from restaurants where is_default) where restaurant_id is null', t);
    execute format('alter table %I alter column restaurant_id set not null', t);
    execute format('create index if not exists %I on %I (restaurant_id)', t || '_restaurant_idx', t);
  end loop;
end $$;

-- ============================================================== helpers
-- Which restaurant does this request belong to? The signed-in staff member's, else the default one.
-- (Transitional: from step 3 the app passes restaurant_id explicitly; this keeps old code paths safe.)
create or replace function public.current_restaurant_id() returns uuid
  language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select restaurant_id from staff where user_id = auth.uid() and active),
    (select id from restaurants where is_default)
  )
$$;

create or replace function public.main_branch_id(rid uuid) returns uuid
  language sql stable security definer set search_path = public
as $$ select id from branches where restaurant_id = rid and is_main $$;

-- Does the signed-in user have one of these roles in that restaurant?
create or replace function public.has_role_in(rid uuid, roles text[]) returns boolean
  language sql stable security definer set search_path = public
as $$
  select exists (select 1 from staff where user_id = auth.uid() and active and restaurant_id = rid and role = any(roles))
$$;

create or replace function public.is_platform_admin() returns boolean
  language sql stable security definer set search_path = public
as $$ select exists (select 1 from platform_admins where user_id = auth.uid()) $$;

-- new rows go to the signed-in staff member's restaurant (or the default one) unless they say otherwise
do $$
declare t text;
begin
  foreach t in array array['settings','categories','menu_items','delivery_zones','staff','orders','promo_codes','expenses',
    'reviews','customer_notes','blocked_phones','stock_items','stock_moves','suppliers','purchases','supplier_payments',
    'cash_handovers','day_closings']
  loop
    execute format('alter table %I alter column restaurant_id set default public.current_restaurant_id()', t);
  end loop;
end $$;

-- rows whose restaurant follows from their parent (so background jobs and triggers file them correctly)
create or replace function public.inherit_restaurant() returns trigger
  language plpgsql security definer set search_path = public
as $$
begin
  if tg_table_name = 'stock_moves' then
    new.restaurant_id := coalesce((select restaurant_id from stock_items where id = new.stock_item_id), new.restaurant_id);
  elsif tg_table_name = 'reviews' then
    new.restaurant_id := coalesce((select restaurant_id from orders where id = new.order_id), new.restaurant_id);
  elsif tg_table_name = 'supplier_payments' then
    new.restaurant_id := coalesce((select restaurant_id from suppliers where id = new.supplier_id), new.restaurant_id);
  end if;
  return new;
end $$;
drop trigger if exists stock_moves_restaurant on stock_moves;
create trigger stock_moves_restaurant before insert on stock_moves for each row execute function public.inherit_restaurant();
drop trigger if exists reviews_restaurant on reviews;
create trigger reviews_restaurant before insert on reviews for each row execute function public.inherit_restaurant();
drop trigger if exists supplier_payments_restaurant on supplier_payments;
create trigger supplier_payments_restaurant before insert on supplier_payments for each row execute function public.inherit_restaurant();

-- ============================================================== branch_id where work happens per branch
create or replace function public.default_branch() returns trigger
  language plpgsql security definer set search_path = public
as $$
begin
  if new.branch_id is null then new.branch_id := public.main_branch_id(new.restaurant_id); end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['orders','day_closings','cash_handovers','expenses']
  loop
    execute format('alter table %I add column if not exists branch_id uuid references branches(id)', t);
    execute format('update %I x set branch_id = public.main_branch_id(x.restaurant_id) where branch_id is null', t);
    execute format('create index if not exists %I on %I (branch_id)', t || '_branch_idx', t);
    execute format('drop trigger if exists %I on %I', t || '_default_branch', t);
    execute format('create trigger %I before insert on %I for each row execute function public.default_branch()', t || '_default_branch', t);
  end loop;
end $$;

-- staff: which branches they work at (null = all branches of their restaurant)
alter table staff add column if not exists branch_ids uuid[];

-- ============================================================== keys that were unique per shop
alter table settings drop constraint if exists settings_id_check;
create sequence if not exists settings_id_seq start 2 owned by settings.id;
do $$ begin perform setval('settings_id_seq', greatest(2, (select coalesce(max(id), 1) + 1 from settings)), false); end $$;
alter table settings alter column id set default nextval('settings_id_seq');
create unique index if not exists settings_restaurant_key on settings (restaurant_id);

alter table blocked_phones drop constraint if exists blocked_phones_pkey;
alter table blocked_phones add primary key (restaurant_id, phone);
alter table customer_notes drop constraint if exists customer_notes_pkey;
alter table customer_notes add primary key (restaurant_id, phone);
alter table day_closings drop constraint if exists day_closings_pkey;
alter table day_closings alter column branch_id set not null;
alter table day_closings add primary key (restaurant_id, branch_id, day);
drop index if exists promo_codes_code_idx;
create unique index if not exists promo_codes_code_idx on promo_codes (restaurant_id, upper(code));

-- ============================================================== order numbers per restaurant
alter table orders alter column order_no drop identity if exists;
create or replace function public.next_order_no() returns trigger
  language plpgsql security definer set search_path = public
as $$
begin
  if new.order_no is null or tg_op = 'INSERT' then
    update restaurants set next_order_no = next_order_no + 1 where id = new.restaurant_id
    returning next_order_no - 1 into new.order_no;
  end if;
  return new;
end $$;
drop trigger if exists orders_number on orders;
create trigger orders_number before insert on orders for each row execute function public.next_order_no();
create unique index if not exists orders_restaurant_no_key on orders (restaurant_id, order_no);

-- ============================================================== per-restaurant helpers that used settings id 1
create or replace function public.shop_today() returns date
  language sql stable security definer set search_path = public
as $$
  select (now() at time zone coalesce((select timezone from settings where restaurant_id = public.current_restaurant_id()), 'Asia/Dubai'))::date
$$;

-- ============================================================== security rules
-- Every "has_role([...])" rule becomes "has_role_in(restaurant_id, [...])": a role only counts in its own restaurant.
do $$
declare p record; q text; c text; roles text;
begin
  for p in
    select pol.tablename, pol.policyname, pol.cmd, pol.roles, pol.permissive, pol.qual, pol.with_check
    from pg_policies pol
    join information_schema.columns col on col.table_schema = 'public' and col.table_name = pol.tablename and col.column_name = 'restaurant_id'
    where pol.schemaname = 'public'
      and (coalesce(pol.qual, '') ~ 'has_role\(' or coalesce(pol.with_check, '') ~ 'has_role\(')
  loop
    q := replace(p.qual, 'has_role(', 'has_role_in(restaurant_id, ');
    c := replace(p.with_check, 'has_role(', 'has_role_in(restaurant_id, ');
    roles := array_to_string(array(select quote_ident(r) from unnest(p.roles) r), ', ');
    execute format('drop policy %I on %I', p.policyname, p.tablename);
    execute format('create policy %I on %I as %s for %s to %s%s%s', p.policyname, p.tablename, p.permissive, p.cmd, roles,
      case when q is not null then ' using (' || q || ')' else '' end,
      case when c is not null then ' with check (' || c || ')' else '' end);
  end loop;
end $$;

-- child tables: allowed when the parent row is
drop policy if exists "owner write order items" on order_items;
create policy "owner write order items" on order_items for all to authenticated
  using (exists (select 1 from orders o where o.id = order_id and public.has_role_in(o.restaurant_id, array['owner'])))
  with check (exists (select 1 from orders o where o.id = order_id and public.has_role_in(o.restaurant_id, array['owner'])));
-- ("staff read order items" already goes through the orders rules)

drop policy if exists "managers purchase lines" on purchase_lines;
create policy "managers purchase lines" on purchase_lines for all to authenticated
  using (exists (select 1 from purchases p where p.id = purchase_id and public.has_role_in(p.restaurant_id, array['owner','manager'])))
  with check (exists (select 1 from purchases p where p.id = purchase_id and public.has_role_in(p.restaurant_id, array['owner','manager'])));

drop policy if exists "managers recipes" on recipe_lines;
create policy "managers recipes" on recipe_lines for all to authenticated
  using (exists (select 1 from menu_items m where m.id = menu_item_id and public.has_role_in(m.restaurant_id, array['owner','manager'])))
  with check (exists (select 1 from menu_items m where m.id = menu_item_id and public.has_role_in(m.restaurant_id, array['owner','manager']))
    and exists (select 1 from stock_items s join menu_items m on m.id = menu_item_id where s.id = stock_item_id and s.restaurant_id = m.restaurant_id));

-- new tables
alter table restaurants enable row level security;
alter table branches enable row level security;
alter table restaurant_domains enable row level security;
alter table platform_admins enable row level security;
drop policy if exists "staff read own restaurant" on restaurants;
create policy "staff read own restaurant" on restaurants for select to authenticated
  using (exists (select 1 from staff where user_id = auth.uid() and active and restaurant_id = restaurants.id));
drop policy if exists "public read branches" on branches;
create policy "public read branches" on branches for select using (active);
drop policy if exists "owner manage branches" on branches;
create policy "owner manage branches" on branches for all to authenticated
  using (public.has_role_in(restaurant_id, array['owner'])) with check (public.has_role_in(restaurant_id, array['owner']));
-- restaurant_domains and platform_admins: server only (service role), no public rules.

-- ============================================================== check
do $$
declare left_over int;
begin
  select count(*) into left_over from pg_policies
  where schemaname = 'public' and (coalesce(qual, '') ~ 'has_role\(' or coalesce(with_check, '') ~ 'has_role\(');
  if left_over > 0 then raise exception 'migration 020: % security rules still use has_role()', left_over; end if;
end $$;
