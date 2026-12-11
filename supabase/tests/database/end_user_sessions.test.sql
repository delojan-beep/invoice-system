-- A two-factor reset ends the person's sessions. Only an admin with two-factor can
-- do it, and never to themselves. Run with `pnpm test:db`.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000000d1', 'adm@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000a1', 'acc@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000e1', 'e1@test.local', 'authenticated', 'authenticated');
insert into public.profiles (id, name, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'Admin', 'adm@test.local'),
  ('00000000-0000-0000-0000-0000000000a1', 'Accounts', 'acc@test.local'),
  ('00000000-0000-0000-0000-0000000000e1', 'Employee', 'e1@test.local');
insert into public.user_roles (user_id, role) values
  ('00000000-0000-0000-0000-0000000000d1', 'admin'),
  ('00000000-0000-0000-0000-0000000000a1', 'accounts'),
  ('00000000-0000-0000-0000-0000000000e1', 'employee');

insert into auth.sessions (id, user_id) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000e1'),
  ('00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000d1');
insert into auth.refresh_tokens (token, user_id, session_id) values
  ('test-refresh-token', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001');

create function pg_temp.act_as(uid uuid, aal text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

create function pg_temp.sessions(uid uuid) returns bigint language sql as $$
  select count(*) from auth.sessions where user_id = uid;
$$;

select ok(not has_function_privilege('anon', 'public.end_user_sessions(uuid)', 'execute'), 'signed-out visitors cannot call it');

select pg_temp.act_as('00000000-0000-0000-0000-0000000000e1', 'aal1');
select throws_ok(
  $$ select public.end_user_sessions('00000000-0000-0000-0000-0000000000a1') $$,
  '42501', null, 'an employee cannot end sessions'
);
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000a1', 'aal2');
select throws_ok(
  $$ select public.end_user_sessions('00000000-0000-0000-0000-0000000000e1') $$,
  '42501', null, 'accounts cannot end sessions'
);
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1', 'aal1');
select throws_ok(
  $$ select public.end_user_sessions('00000000-0000-0000-0000-0000000000a1') $$,
  '42501', null, 'an admin without two-factor cannot end sessions'
);
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1', 'aal2');
select throws_ok(
  $$ select public.end_user_sessions('00000000-0000-0000-0000-0000000000d1') $$,
  'P0001', 'You can''t reset your own two-factor. Ask another admin.', 'an admin cannot end their own sessions'
);
select public.end_user_sessions('00000000-0000-0000-0000-0000000000a1');
reset role;

select is(pg_temp.sessions('00000000-0000-0000-0000-0000000000a1'), 0::bigint, 'all of the person''s sessions are gone');
select ok(not exists (select 1 from auth.refresh_tokens where token = 'test-refresh-token'), 'their refresh tokens go too');
select is(pg_temp.sessions('00000000-0000-0000-0000-0000000000e1'), 1::bigint, 'other people keep their sessions');
select is(pg_temp.sessions('00000000-0000-0000-0000-0000000000d1'), 1::bigint, 'the admin keeps theirs');

select * from finish();
rollback;
