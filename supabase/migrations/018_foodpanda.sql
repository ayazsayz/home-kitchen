-- Migration 018: foodpanda orders entered by staff.
-- Run once in Supabase → SQL Editor BEFORE deploying this version. Safe on the live database (and safe to run twice).

-- 'foodpanda' as an order source (next to web, WhatsApp, phone, walk-in)
alter table orders drop constraint if exists orders_source_check;
alter table orders add constraint orders_source_check check (source in ('web', 'whatsapp', 'phone', 'walkin', 'foodpanda'));

-- the order number on the foodpanda tablet, to match orders and payouts
alter table orders add column if not exists external_ref text not null default '';

-- optional foodpanda price per dish (empty = same as the menu price)
alter table menu_items add column if not exists price_foodpanda numeric(10,3) check (price_foodpanda is null or price_foodpanda >= 0);

-- foodpanda commission %, to show what actually reaches the shop
alter table settings add column if not exists foodpanda_commission numeric(5,2) not null default 0
  check (foodpanda_commission >= 0 and foodpanda_commission <= 100);
