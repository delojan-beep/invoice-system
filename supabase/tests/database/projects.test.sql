-- Projects: who can read and change them, the name rules, confirming an inbox item onto a project,
-- and the activity log actions for projects. Run with `pnpm test:db`. Each test acts as a user by setting the
-- JWT claims Supabase would send. Counts only the fixture rows (by id), because the dev database has other rows.
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

-- ---------------------------------------------------------------------------
-- Fixtures (as the database owner)
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000000f1', 'pj-acc@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000f2', 'pj-adm@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000f3', 'pj-emp@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000f4', 'pj-ap@test.local', 'authenticated', 'authenticated');

insert into public.profiles (id, name, email) values
  ('00000000-0000-0000-0000-0000000000f1', 'Project Accounts', 'pj-acc@test.local'),
  ('00000000-0000-0000-0000-0000000000f2', 'Project Admin', 'pj-adm@test.local'),
  ('00000000-0000-0000-0000-0000000000f3', 'Project Employee', 'pj-emp@test.local'),
  ('00000000-0000-0000-0000-0000000000f4', 'Project Approver', 'pj-ap@test.local');

insert into public.user_roles (user_id, role) values
  ('00000000-0000-0000-0000-0000000000f1', 'accounts'),
  ('00000000-0000-0000-0000-0000000000f2', 'admin'),
  ('00000000-0000-0000-0000-0000000000f3', 'employee'),
  ('00000000-0000-0000-0000-0000000000f4', 'approver');

insert into public.vendors (id, name, aliases) values
  ('94000000-0000-0000-0000-000000000001', 'Projects Test Vendor', array['PROJECTS TEST']);

insert into public.projects (id, name) values
  ('93000000-0000-0000-0000-000000000001', 'Proj Fixture Alpha'),
  ('93000000-0000-0000-0000-000000000002', 'Proj Fixture Beta');

-- Two inbox items ready to confirm: an uploaded file with no project, and an email with a project.
insert into public.bill_inbox (id, source, status, storage_path, file_name, mime_type, size_bytes, created_by) values
  ('92000000-0000-0000-0000-000000000001', 'upload', 'ready', 'inbox/pj-test-1.pdf', 'pj-test-1.pdf', 'application/pdf', 100,
   '00000000-0000-0000-0000-0000000000f1');
insert into public.bill_inbox (id, source, status, email_text, email_message_id, email_from) values
  ('92000000-0000-0000-0000-000000000002', 'email', 'ready', 'Total due 412.80 CAD', 'pj-msg-1', 'billing@example.test');

-- Acts as a signed-in user at the given assurance level.
create function pg_temp.act_as(uid uuid, aal text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

-- Acts as a signed-out visitor.
create function pg_temp.act_as_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform set_config('role', 'anon', true);
end;
$$;

-- Number of the fixture projects the signed-in user can see.
create function pg_temp.projects_visible() returns bigint language sql as $$
  select count(*) from public.projects where id in ('93000000-0000-0000-0000-000000000001', '93000000-0000-0000-0000-000000000002');
$$;

-- ---------------------------------------------------------------------------
-- Accounts and admin: add, rename, archive
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000f1', 'aal2');
select is(pg_temp.projects_visible(), 2::bigint, 'accounts can read the projects');
select lives_ok(
  $$insert into public.projects (id, name) values ('93000000-0000-0000-0000-000000000003', 'Proj Fixture Gamma')$$,
  'accounts can add a project'
);
select lives_ok(
  $$update public.projects set name = 'Proj Fixture Gamma renamed' where id = '93000000-0000-0000-0000-000000000003'$$,
  'accounts can rename a project'
);
select lives_ok(
  $$update public.projects set archived_at = now() where id = '93000000-0000-0000-0000-000000000003'$$,
  'accounts can archive a project'
);
reset role;
select is(
  (select name from public.projects where id = '93000000-0000-0000-0000-000000000003'),
  'Proj Fixture Gamma renamed', 'the rename was saved'
);
select isnt(
  (select archived_at from public.projects where id = '93000000-0000-0000-0000-000000000003'),
  null::timestamptz, 'the archive date was saved'
);

select pg_temp.act_as('00000000-0000-0000-0000-0000000000f2', 'aal2');
select lives_ok(
  $$insert into public.projects (id, name) values ('93000000-0000-0000-0000-000000000004', 'Proj Fixture Delta')$$,
  'admin can add a project'
);
reset role;

-- ---------------------------------------------------------------------------
-- Employees and approvers can neither read nor write
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000f3', 'aal2');
select is(pg_temp.projects_visible(), 0::bigint, 'an employee sees no projects');
select throws_ok(
  $$insert into public.projects (name) values ('Employee probe')$$,
  '42501', null,
  'an employee cannot add a project'
);
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000f4', 'aal2');
select is(pg_temp.projects_visible(), 0::bigint, 'an approver sees no projects');
select throws_ok(
  $$insert into public.projects (name) values ('Approver probe')$$,
  '42501', null,
  'an approver cannot add a project'
);
-- Row-level security filters the update to zero rows rather than raising an error.
select lives_ok(
  $$update public.projects set name = 'Approver rename' where id = '93000000-0000-0000-0000-000000000001'$$,
  'an approver update finds no rows to change'
);
reset role;
select is(
  (select name from public.projects where id = '93000000-0000-0000-0000-000000000001'),
  'Proj Fixture Alpha', 'the approver did not rename the project'
);

-- ---------------------------------------------------------------------------
-- Projects are never deleted, and signed-out visitors get nothing
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000f1', 'aal2');
select throws_ok(
  $$delete from public.projects where id = '93000000-0000-0000-0000-000000000002'$$,
  '42501', null,
  'nobody can delete a project, not even accounts'
);
reset role;

select pg_temp.act_as_anon();
select throws_ok(
  $$select count(*) from public.projects$$,
  '42501', null,
  'signed-out visitors cannot read projects'
);
select throws_ok(
  $$insert into public.projects (name) values ('Anon probe')$$,
  '42501', null,
  'signed-out visitors cannot add a project'
);
reset role;

-- ---------------------------------------------------------------------------
-- Name rules: unique ignoring capitals and spaces, not blank, at most 120 characters
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000f1', 'aal2');
select throws_ok(
  $$insert into public.projects (name) values ('  proj FIXTURE alpha  ')$$,
  '23505', null,
  'a duplicate name that differs only in case and spaces is refused'
);
select throws_ok(
  $$insert into public.projects (name) values ('   ')$$,
  '23514', null,
  'a blank project name is refused'
);
select throws_ok(
  $$insert into public.projects (name) values (repeat('x', 121))$$,
  '23514', null,
  'a project name over 120 characters is refused'
);

-- ---------------------------------------------------------------------------
-- Confirming an inbox item, with and without a project
-- ---------------------------------------------------------------------------

select lives_ok(
  $$select public.confirm_bill_inbox('92000000-0000-0000-0000-000000000001', '94000000-0000-0000-0000-000000000001',
    '2026-11-01', 41280, 'CAD', null, 'PJ-NO-1', null, null)$$,
  'confirming works without a project'
);
select lives_ok(
  $$select public.confirm_bill_inbox('92000000-0000-0000-0000-000000000002', '94000000-0000-0000-0000-000000000001',
    '2026-11-02', 41280, 'CAD', null, null, null, 'With a project', '93000000-0000-0000-0000-000000000001')$$,
  'confirming works with a project'
);
reset role;

select is(
  (select b.project_id from public.bill_inbox i join public.bills b on b.id = i.bill_id where i.id = '92000000-0000-0000-0000-000000000001'),
  null::uuid, 'a bill confirmed without a project has none'
);
select is(
  (select b.project_id from public.bill_inbox i join public.bills b on b.id = i.bill_id where i.id = '92000000-0000-0000-0000-000000000002'),
  '93000000-0000-0000-0000-000000000001'::uuid, 'the bill confirmed with a project gets that project'
);
select is(
  (select count(*) from pg_proc where proname = 'confirm_bill_inbox' and pronamespace = 'public'::regnamespace),
  1::bigint, 'only one confirm_bill_inbox exists'
);
select ok(
  not has_function_privilege('anon', 'public.confirm_bill_inbox(uuid,uuid,date,bigint,text,date,text,uuid,text,uuid)', 'execute'),
  'signed-out visitors cannot run confirm_bill_inbox'
);
select ok(
  has_function_privilege('authenticated', 'public.confirm_bill_inbox(uuid,uuid,date,bigint,text,date,text,uuid,text,uuid)', 'execute'),
  'signed-in users can run confirm_bill_inbox'
);

-- ---------------------------------------------------------------------------
-- Activity log: the two project actions are accepted, anything else is still refused
-- ---------------------------------------------------------------------------

select lives_ok(
  $$insert into public.reconciliation_events (action, detail) values ('save_project', '{"project_id": "93000000-0000-0000-0000-000000000001"}')$$,
  'save_project is an accepted activity'
);
select lives_ok(
  $$insert into public.reconciliation_events (action, detail) values ('archive_project', '{"archived": true}')$$,
  'archive_project is an accepted activity'
);
select throws_ok(
  $$insert into public.reconciliation_events (action) values ('rename_everything')$$,
  '23514', null,
  'an unknown activity is still refused'
);

select * from finish();
rollback;
