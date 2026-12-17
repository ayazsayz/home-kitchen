-- Migration 029: the platform team — roles, names, switching people off.
--  - platform_admins gets role (super_admin / admin / billing / support / viewer), name, active, invited_by, last_seen_at.
--  - Everyone already there becomes a super admin.
--  - is_platform_admin() only counts active people.
-- Run once in Supabase → SQL Editor, after 028. Safe to run twice.

alter table platform_admins add column if not exists role text not null default 'super_admin';
alter table platform_admins add column if not exists name text not null default '';
alter table platform_admins add column if not exists active boolean not null default true;
alter table platform_admins add column if not exists invited_by text not null default '';
alter table platform_admins add column if not exists last_seen_at timestamptz;
alter table platform_admins add column if not exists email text not null default '';
update platform_admins p set email = u.email from auth.users u where u.id = p.user_id and p.email = '';
do $$ begin
  alter table platform_admins add constraint platform_admins_role check (role in ('super_admin', 'admin', 'billing', 'support', 'viewer'));
exception when duplicate_object then null; end $$;
-- new people get a role chosen in the Team tab (viewer if none)
alter table platform_admins alter column role set default 'viewer';

create or replace function public.is_platform_admin() returns boolean
  language sql stable security definer set search_path = public
as $$ select exists (select 1 from platform_admins where user_id = auth.uid() and active) $$;
