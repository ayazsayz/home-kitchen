-- Migration 027: restaurants can pay invoices online by card.
--  - invoice_checkouts: one row per card checkout started from the Plan page (Stripe or Ziina hosted page).
--    When the provider says it's paid, a confirmed "card" payment is added to the invoice (once).
-- Run once in Supabase → SQL Editor, after 026. Safe to run twice.

create table if not exists invoice_checkouts (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  provider text not null,
  ref text unique,
  amount numeric(12,2) not null,
  currency text not null,
  status text not null default 'started' check (status in ('started', 'paid', 'failed')),
  started_by text not null default '',
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index if not exists invoice_checkouts_open on invoice_checkouts (status, created_at) where status = 'started';

alter table invoice_checkouts enable row level security;
revoke all on invoice_checkouts from anon, authenticated;
