-- Migration 022: branches (Phase 2, step 1).
--  - Per-branch menu: a branch can change a dish's price / foodpanda price or mark it sold out (branch_menu).
--  - Per-branch opening: branches.is_open and optional branches.hours (null = the restaurant's hours).
--  - Delivery areas can belong to one branch (delivery_zones.branch_id; null = every branch).
--  - Stock per branch: stock_levels holds each branch's quantity; stock_items.qty stays the total of all branches.
--    Sales take stock from the order's branch, purchases add to the purchase's branch.
--  - Staff limited to some branches (staff.branch_ids) only see those branches' orders.
-- Run once in Supabase → SQL Editor, after 021. Safe to run twice.

-- ============================================================== branches: opening
alter table branches alter column restaurant_id set default public.current_restaurant_id(); -- owners add branches from Settings
alter table branches add column if not exists is_open boolean not null default true;
alter table branches add column if not exists hours jsonb;          -- null = use the restaurant's hours
alter table branches add column if not exists map_lat double precision;
alter table branches add column if not exists map_lng double precision;

-- ============================================================== per-branch menu
create table if not exists branch_menu (
  branch_id uuid not null references branches(id) on delete cascade,
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  restaurant_id uuid not null default public.current_restaurant_id() references restaurants(id) on delete cascade,
  price numeric(10,2),             -- null = menu price
  price_foodpanda numeric(10,2),   -- null = the dish's foodpanda price
  available boolean,               -- null = as on the menu; false = sold out at this branch
  primary key (branch_id, menu_item_id)
);
create index if not exists branch_menu_restaurant_idx on branch_menu (restaurant_id);
alter table branch_menu enable row level security;
drop policy if exists "staff read branch menu" on branch_menu;
create policy "staff read branch menu" on branch_menu for select to authenticated using (restaurant_id = public.current_restaurant_id());
drop policy if exists "managers write branch menu" on branch_menu;
create policy "managers write branch menu" on branch_menu for all to authenticated
  using (public.has_role_in(restaurant_id, array['owner','manager']))
  with check (public.has_role_in(restaurant_id, array['owner','manager'])
    and exists (select 1 from branches b where b.id = branch_id and b.restaurant_id = branch_menu.restaurant_id)
    and exists (select 1 from menu_items m where m.id = menu_item_id and m.restaurant_id = branch_menu.restaurant_id));

-- ============================================================== delivery areas per branch
alter table delivery_zones add column if not exists branch_id uuid references branches(id) on delete set null;

-- ============================================================== stock per branch
create table if not exists stock_levels (
  branch_id uuid not null references branches(id) on delete cascade,
  stock_item_id uuid not null references stock_items(id) on delete cascade,
  restaurant_id uuid not null default public.current_restaurant_id() references restaurants(id) on delete cascade,
  qty numeric(14,3) not null default 0,
  primary key (branch_id, stock_item_id)
);
create index if not exists stock_levels_restaurant_idx on stock_levels (restaurant_id);
alter table stock_levels enable row level security;
drop policy if exists "kitchen reads stock levels" on stock_levels;
create policy "kitchen reads stock levels" on stock_levels for select to authenticated
  using (public.has_role_in(restaurant_id, array['owner','manager','cook']));
drop policy if exists "managers stock levels" on stock_levels;
create policy "managers stock levels" on stock_levels for all to authenticated
  using (public.has_role_in(restaurant_id, array['owner','manager'])) with check (public.has_role_in(restaurant_id, array['owner','manager']));

-- today's quantities belong to each restaurant's main branch
insert into stock_levels (branch_id, stock_item_id, restaurant_id, qty)
select public.main_branch_id(s.restaurant_id), s.id, s.restaurant_id, s.qty from stock_items s
where public.main_branch_id(s.restaurant_id) is not null
on conflict do nothing;

alter table stock_moves add column if not exists branch_id uuid references branches(id);
update stock_moves m set branch_id = public.main_branch_id(m.restaurant_id) where branch_id is null;
alter table purchases add column if not exists branch_id uuid references branches(id);
update purchases p set branch_id = public.main_branch_id(p.restaurant_id) where branch_id is null;
do $$
declare t text;
begin
  foreach t in array array['stock_moves', 'purchases']
  loop
    execute format('drop trigger if exists %I on %I', t || '_default_branch', t);
    execute format('create trigger %I before insert on %I for each row execute function public.default_branch()', t || '_default_branch', t);
  end loop;
end $$;
-- default_branch runs after inherit_restaurant (trigger names sort: stock_moves_default_branch < stock_moves_restaurant),
-- so set the branch from the restaurant in the same trigger function when the restaurant is filled in late.
create or replace function public.inherit_restaurant() returns trigger
  language plpgsql security definer set search_path = public
as $$
begin
  if tg_table_name = 'stock_moves' then
    new.restaurant_id := coalesce((select restaurant_id from stock_items where id = new.stock_item_id), new.restaurant_id);
    if new.branch_id is null or not exists (select 1 from branches where id = new.branch_id and restaurant_id = new.restaurant_id) then
      new.branch_id := public.main_branch_id(new.restaurant_id);
    end if;
  elsif tg_table_name = 'reviews' then
    new.restaurant_id := coalesce((select restaurant_id from orders where id = new.order_id), new.restaurant_id);
  elsif tg_table_name = 'supplier_payments' then
    new.restaurant_id := coalesce((select restaurant_id from suppliers where id = new.supplier_id), new.restaurant_id);
  end if;
  return new;
end $$;

-- a stock move changes that branch's quantity and the total
create or replace function public.apply_stock_move() returns trigger
  language plpgsql security definer set search_path = public
as $$
begin
  update stock_items set qty = qty + new.change where id = new.stock_item_id;
  insert into stock_levels (branch_id, stock_item_id, restaurant_id, qty)
  values (coalesce(new.branch_id, public.main_branch_id(new.restaurant_id)), new.stock_item_id, new.restaurant_id, new.change)
  on conflict (branch_id, stock_item_id) do update set qty = stock_levels.qty + excluded.qty;
  return new;
end $$;

-- completing an order takes stock from the order's branch
create or replace function public.deduct_order_stock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' and not coalesce(new.stock_deducted, false) then
    insert into stock_moves (stock_item_id, change, kind, ref_id, note, branch_id)
    select x.stock_item_id, -sum(x.q), 'sale', new.id, 'Order #' || new.order_no, new.branch_id
    from (
      select r.stock_item_id, r.qty * oi.qty as q
      from order_items oi join recipe_lines r on r.menu_item_id = oi.menu_item_id
      where oi.order_id = new.id
      union all
      select r.stock_item_id, r.qty * oi.qty * (d->>'qty')::numeric
      from order_items oi
      cross join lateral jsonb_array_elements(coalesce(oi.deal_items, '[]'::jsonb)) d
      join recipe_lines r on r.menu_item_id = (d->>'item_id')::uuid
      where oi.order_id = new.id
    ) x
    group by x.stock_item_id;
    new.stock_deducted := true;
  end if;
  return new;
end $$;

-- ============================================================== staff limited to some branches
-- true when the signed-in staff member may work at this branch (no branch list = every branch)
create or replace function public.in_my_branches(bid uuid) returns boolean
  language sql stable security definer set search_path = public
as $$
  select coalesce((select s.branch_ids is null or cardinality(s.branch_ids) = 0 or bid = any(s.branch_ids)
                   from staff s where s.user_id = auth.uid() and s.active), false)
$$;

drop policy if exists "kitchen read orders" on orders;
create policy "kitchen read orders" on orders for select to authenticated
  using (public.has_role_in(restaurant_id, array['owner','manager','cook']) and public.in_my_branches(branch_id));
drop policy if exists "kitchen update orders" on orders;
create policy "kitchen update orders" on orders for update to authenticated
  using (public.has_role_in(restaurant_id, array['owner','manager','cook']) and public.in_my_branches(branch_id))
  with check (public.has_role_in(restaurant_id, array['owner','manager','cook']) and public.in_my_branches(branch_id));

-- staff can read their restaurant's branches (also inactive ones, for the settings screen)
drop policy if exists "staff read branches" on branches;
create policy "staff read branches" on branches for select to authenticated
  using (exists (select 1 from staff where user_id = auth.uid() and active and restaurant_id = branches.restaurant_id));

-- riders limited to some branches only get those branches' deliveries
do $$
declare p record; q text; c text;
begin
  for p in select policyname, cmd, qual, with_check from pg_policies
           where schemaname = 'public' and tablename = 'orders' and policyname like 'driver%' and coalesce(qual, '') !~ 'in_my_branches'
  loop
    q := case when p.qual is null then null else '(' || p.qual || ') and public.in_my_branches(branch_id)' end;
    c := case when p.with_check is null then null else '(' || p.with_check || ') and public.in_my_branches(branch_id)' end;
    execute format('drop policy %I on orders', p.policyname);
    execute format('create policy %I on orders for %s to authenticated%s%s', p.policyname, p.cmd,
      case when q is not null then ' using (' || q || ')' else '' end,
      case when c is not null then ' with check (' || c || ')' else '' end);
  end loop;
end $$;
