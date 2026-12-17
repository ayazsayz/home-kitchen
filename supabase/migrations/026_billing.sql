-- Migration 026: billing — invoices, payments, and paid-until on each restaurant.
--  - restaurants.paid_until: the subscription is paid up to this moment. A trial's starts at its trial end.
--  - invoices: one per billing period (or made by hand in the portal), numbered INV-<year>-<0001>.
--  - payments: recorded by the platform, or reported by the restaurant ("I've paid") and then confirmed.
--  - The daily billing job (/api/cron/billing) issues invoices before paid_until, marks restaurants overdue after
--    the due date and pauses them after the grace days. A confirmed payment extends paid_until and reactivates.
-- Run once in Supabase → SQL Editor, after 025. Safe to run twice.

alter table restaurants add column if not exists paid_until timestamptz;
-- trials are paid up to the end of the trial; other existing restaurants start a month from now.
-- The default restaurant (the original install) is left empty = never billed. Empty paid_until always means "not billed".
update restaurants set paid_until = coalesce(trial_ends_at, now() + interval '1 month')
where paid_until is null and status in ('trial', 'active', 'overdue') and not is_default;

create sequence if not exists invoice_no_seq;

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  plan_id uuid references plans(id) on delete set null,
  description text not null default '',
  period_start timestamptz,
  period_end timestamptz,
  amount numeric(12,2) not null check (amount >= 0),
  currency text not null default 'PKR',
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  issued_at timestamptz not null default now(),
  due_at timestamptz not null,
  paid_at timestamptz,
  created_by text not null default 'billing',
  created_at timestamptz not null default now()
);
create index if not exists invoices_restaurant on invoices (restaurant_id, issued_at desc);
create index if not exists invoices_open on invoices (status, due_at);
-- one invoice per restaurant per period (the billing job is safe to run twice)
create unique index if not exists invoices_period on invoices (restaurant_id, period_start) where period_start is not null and status <> 'void';

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  method text not null default 'bank' check (method in ('bank', 'cash', 'jazzcash', 'easypaisa', 'card', 'other')),
  reference text not null default '',
  note text not null default '',
  status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'rejected')),
  reported_by text not null default '',
  confirmed_by text not null default '',
  paid_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists payments_invoice on payments (invoice_id);
create index if not exists payments_pending on payments (status) where status = 'pending';

-- only the server (service role) reads and writes billing
alter table invoices enable row level security;
alter table payments enable row level security;
revoke all on invoices, payments from anon, authenticated;
revoke all on sequence invoice_no_seq from anon, authenticated;

-- next invoice number, e.g. INV-2026-0042
create or replace function public.next_invoice_number() returns text
  language sql volatile security definer set search_path = public
as $$ select 'INV-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('invoice_no_seq')::text, 4, '0') $$;
revoke all on function public.next_invoice_number() from public, anon, authenticated;
grant execute on function public.next_invoice_number() to service_role;
