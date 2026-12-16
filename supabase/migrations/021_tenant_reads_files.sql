-- Migration 021: multi-restaurant — reads and photo files.
--  - Menus, categories, delivery areas and settings were readable by anyone. Customers' pages load them on the
--    server, so the browser only needs them for signed-in staff: now staff see only their own restaurant's rows.
--  - Photo and receipt files: staff can only add, change or delete files in their own restaurant's folder
--    (<restaurant id>/...). Files from before (no restaurant folder) belong to the default restaurant.
-- Run once in Supabase → SQL Editor, after 020. Safe to run twice.

do $$
declare t text;
begin
  foreach t in array array['categories', 'menu_items', 'delivery_zones', 'settings']
  loop
    execute format('drop policy if exists %I on %I', 'public read ' || case t when 'menu_items' then 'menu' when 'delivery_zones' then 'zones' else t end, t);
    execute format('drop policy if exists %I on %I', 'staff read own ' || t, t);
    execute format('create policy %I on %I for select to authenticated using (restaurant_id = public.current_restaurant_id())', 'staff read own ' || t, t);
  end loop;
end $$;

create or replace function public.can_manage_file(path text, roles text[]) returns boolean
  language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from staff s
    where s.user_id = auth.uid() and s.active and s.role = any(roles)
      and (split_part(path, '/', 1) = s.restaurant_id::text
           or (split_part(path, '/', 1) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and s.restaurant_id = (select id from restaurants where is_default)))
  )
$$;

drop policy if exists "staff upload menu images" on storage.objects;
create policy "staff upload menu images" on storage.objects for insert to authenticated
  with check (bucket_id = 'menu' and public.can_manage_file(name, array['owner','manager']));
drop policy if exists "staff update menu images" on storage.objects;
create policy "staff update menu images" on storage.objects for update to authenticated
  using (bucket_id = 'menu' and public.can_manage_file(name, array['owner','manager']));
drop policy if exists "staff delete menu images" on storage.objects;
create policy "staff delete menu images" on storage.objects for delete to authenticated
  using (bucket_id = 'menu' and public.can_manage_file(name, array['owner','manager']));
drop policy if exists "staff upload receipts" on storage.objects;
create policy "staff upload receipts" on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and public.can_manage_file(name, array['owner','manager']));
drop policy if exists "staff read receipts" on storage.objects;
create policy "staff read receipts" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.can_manage_file(name, array['owner','manager']));
drop policy if exists "staff delete receipts" on storage.objects;
create policy "staff delete receipts" on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and public.can_manage_file(name, array['owner','manager']));
