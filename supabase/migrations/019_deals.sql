-- Migration 019: combo deals (e.g. 2 burgers + fries + 2 drinks).
-- Run once in Supabase → SQL Editor BEFORE deploying this version. Safe on the live database (and safe to run twice).

-- A deal is a dish with what's inside it: {"slots":[{"id","label","qty","item_id"} | {"id","label","qty","choices":[{"item_id","extra"}]}]}
alter table menu_items add column if not exists deal jsonb;

-- On an order: the dishes inside ONE deal [{"item_id","name","qty"}], so stock and reports count them
alter table order_items add column if not exists deal_items jsonb not null default '[]';

-- Deduct ingredients for dishes ordered on their own AND for the dishes inside deals
create or replace function public.deduct_order_stock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' and not coalesce(new.stock_deducted, false) then
    insert into stock_moves (stock_item_id, change, kind, ref_id, note)
    select x.stock_item_id, -sum(x.q), 'sale', new.id, 'Order #' || new.order_no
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
