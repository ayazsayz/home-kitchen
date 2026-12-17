-- Migration 028: platform users and restaurant staff are separate people.
--  - A platform user (platform_admins) can't be added as a restaurant's staff member, and a restaurant staff member
--    can't be made a platform user. The only exception is a temporary support login (staff.support_until set).
--  - Existing overlaps are not changed (listed by the query at the end); fix them by hand.
-- Run once in Supabase → SQL Editor, after 027. Safe to run twice.

create or replace function public.keep_platform_separate() returns trigger
  language plpgsql security definer set search_path = public
as $$
begin
  if tg_table_name = 'staff' then
    if new.support_until is null and exists (select 1 from platform_admins where user_id = new.user_id) then
      raise exception 'PLATFORM_USER: this login is a platform user and can''t be a restaurant staff member' using errcode = '23514';
    end if;
  elsif tg_table_name = 'platform_admins' then
    if exists (select 1 from staff where user_id = new.user_id and support_until is null) then
      raise exception 'RESTAURANT_STAFF: this login is a restaurant staff member and can''t be a platform user' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists keep_platform_separate on staff;
create trigger keep_platform_separate before insert or update of user_id, support_until on staff
  for each row execute function public.keep_platform_separate();
drop trigger if exists keep_platform_separate on platform_admins;
create trigger keep_platform_separate before insert or update of user_id on platform_admins
  for each row execute function public.keep_platform_separate();

-- restaurant sub-domains are matched without caring about capitals (My-Kitchen → my-kitchen.example.com)
create unique index if not exists restaurants_slug_lower on restaurants (lower(slug));

-- Overlaps that existed before this migration (should be empty):
--   select u.email from platform_admins p join staff s on s.user_id = p.user_id and s.support_until is null join auth.users u on u.id = p.user_id;
