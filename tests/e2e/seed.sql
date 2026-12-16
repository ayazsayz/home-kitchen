-- Test data on top of supabase/schema.sql (which already adds a sample menu): one owner login.
insert into auth.users (id, email, encrypted_password) values ('11111111-1111-1111-1111-111111111111', 'owner@test.com', 'secret123') on conflict do nothing;
insert into staff (user_id, name, email, role, active) values ('11111111-1111-1111-1111-111111111111', 'owner', 'owner@test.com', 'owner', true) on conflict do nothing;
update settings set is_open = true, auto_hours = false;
