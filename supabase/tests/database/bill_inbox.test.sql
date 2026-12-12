-- Bills inbox: who can see and change it, the row rules, and confirming an item into a bill.
-- Run with `pnpm test:db`. Each test acts as a user by setting the JWT claims Supabase would send.
-- Counts only the fixture rows (by id), because the dev database has other rows.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

-- ---------------------------------------------------------------------------
-- Fixtures (as the database owner)
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000000e2', 'bi-e1@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000c2', 'bi-ap1@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000a2', 'bi-acc@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000d2', 'bi-adm@test.local', 'authenticated', 'authenticated');

insert into public.profiles (id, name, email) values
  ('00000000-0000-0000-0000-0000000000e2', 'Inbox Employee', 'bi-e1@test.local'),
  ('00000000-0000-0000-0000-0000000000c2', 'Inbox Approver', 'bi-ap1@test.local'),
  ('00000000-0000-0000-0000-0000000000a2', 'Inbox Accounts', 'bi-acc@test.local'),
  ('00000000-0000-0000-0000-0000000000d2', 'Inbox Admin', 'bi-adm@test.local');

insert into public.user_roles (user_id, role) values
  ('00000000-0000-0000-0000-0000000000e2', 'employee'),
  ('00000000-0000-0000-0000-0000000000c2', 'approver'),
  ('00000000-0000-0000-0000-0000000000a2', 'accounts'),
  ('00000000-0000-0000-0000-0000000000d2', 'admin');

insert into public.vendors (id, name, aliases) values
  ('31000000-0000-0000-0000-000000000001', 'Inbox Test Vendor', array['INBOX TEST']);

-- Two items ready to check: one uploaded file, one email body.
insert into public.bill_inbox (id, source, status, storage_path, file_name, mime_type, size_bytes, created_by) values
  ('91000000-0000-0000-0000-000000000001', 'upload', 'ready', 'inbox/bi-test-1.pdf', 'bi-test-1.pdf', 'application/pdf', 100,
   '00000000-0000-0000-0000-0000000000a2');
insert into public.bill_inbox (id, source, status, email_text, email_message_id, email_from) values
  ('91000000-0000-0000-0000-000000000002', 'email', 'ready', 'Total due 412.80 USD', 'bi-msg-1', 'billing@example.test');

-- Acts as a signed-in user at the given assurance level.
create function pg_temp.act_as(uid uuid, aal text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

-- Number of the fixture inbox items the signed-in user can see.
create function pg_temp.inbox_rows_visible() returns bigint language sql as $$
  select count(*) from public.bill_inbox
  where id in ('91000000-0000-0000-0000-000000000001', '91000000-0000-0000-0000-000000000002', '91000000-0000-0000-0000-000000000003');
$$;

-- ---------------------------------------------------------------------------
-- Row rules (as the database owner, so only the checks are tested)
-- ---------------------------------------------------------------------------

select throws_ok(
  $$insert into public.bill_inbox (source, storage_path, status) values ('upload', 'inbox/bi-half.pdf', 'reading')$$,
  '23514', null,
  'a file must have its name, type and size'
);

select throws_ok(
  $$insert into public.bill_inbox (source, status) values ('email', 'reading')$$,
  '23514', null,
  'an item needs a file or the email text'
);

select throws_ok(
  $$insert into public.bill_inbox (source, email_text, email_message_id, status) values ('email', 'Again', 'bi-msg-1', 'reading')$$,
  '23505', null,
  'a re-delivered email cannot make a second item'
);

select throws_ok(
  $$insert into public.bill_inbox (source, status, storage_path, file_name, mime_type, size_bytes)
    values ('upload', 'confirmed', 'inbox/bi-no-bill.pdf', 'bi-no-bill.pdf', 'application/pdf', 100)$$,
  '23514', null,
  'a confirmed item must point at its bill'
);

select throws_ok(
  $$insert into public.bill_inbox (source, status, storage_path, file_name, mime_type, size_bytes)
    values ('upload', 'reading', 'inbox/bi-bad-type.gif', 'bi-bad-type.gif', 'image/gif', 100)$$,
  '23514', null,
  'only PDF, JPEG and PNG files are accepted'
);

-- ---------------------------------------------------------------------------
-- Who can see and write the inbox
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000a2', 'aal2');
select is(pg_temp.inbox_rows_visible(), 2::bigint, 'accounts can read the inbox items');
select lives_ok(
  $$insert into public.bill_inbox (id, source, storage_path, file_name, mime_type, size_bytes, created_by)
    values ('91000000-0000-0000-0000-000000000003', 'upload', 'inbox/bi-test-3.png', 'bi-test-3.png', 'image/png', 200,
      '00000000-0000-0000-0000-0000000000a2')$$,
  'accounts can add an inbox item'
);
select lives_ok(
  $$update public.bill_inbox set status = 'discarded' where id = '91000000-0000-0000-0000-000000000003'$$,
  'accounts can discard an inbox item'
);
select lives_ok(
  $$insert into storage.objects (bucket_id, name) values ('bill-files', 'inbox/bi-upload-ok.pdf')$$,
  'accounts can upload a file into inbox/'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('bill-files', 'inbox-ish/bi-upload-no.pdf')$$,
  '42501', null,
  'accounts cannot upload outside inbox/ or a bill folder'
);
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000d2', 'aal2');
select is(pg_temp.inbox_rows_visible(), 3::bigint, 'admin can read the inbox items');
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000e2', 'aal2');
select is(pg_temp.inbox_rows_visible(), 0::bigint, 'an employee sees no inbox items');
select throws_ok(
  $$insert into public.bill_inbox (source, email_text, status) values ('email', 'Employee probe', 'reading')$$,
  '42501', null,
  'an employee cannot add an inbox item'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('bill-files', 'inbox/bi-employee.pdf')$$,
  '42501', null,
  'an employee cannot upload into inbox/'
);
select throws_ok(
  $$select public.confirm_bill_inbox('91000000-0000-0000-0000-000000000001', '31000000-0000-0000-0000-000000000001',
    '2026-11-01', 41280, 'CAD', null, 'INV-1', null, null)$$,
  '42501', null,
  'an employee cannot confirm an inbox item'
);
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000c2', 'aal2');
select is(pg_temp.inbox_rows_visible(), 0::bigint, 'an approver sees no inbox items');
-- Row-level security filters the update to zero rows rather than raising an error.
select lives_ok(
  $$update public.bill_inbox set status = 'discarded' where id = '91000000-0000-0000-0000-000000000001'$$,
  'an approver update finds no rows to change'
);
reset role;
select is(
  (select status::text from public.bill_inbox where id = '91000000-0000-0000-0000-000000000001'),
  'ready', 'the approver did not change the inbox item'
);

-- ---------------------------------------------------------------------------
-- Confirming an item creates the bill once, links the file, and writes the audit trail
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000a2', 'aal2');
select lives_ok(
  $$select public.confirm_bill_inbox('91000000-0000-0000-0000-000000000001', '31000000-0000-0000-0000-000000000001',
    '2026-11-01', 41280, 'CAD', null, 'INV-88213', null, null)$$,
  'accounts can confirm a ready item'
);
select throws_ok(
  $$select public.confirm_bill_inbox('91000000-0000-0000-0000-000000000001', '31000000-0000-0000-0000-000000000001',
    '2026-11-01', 41280, 'CAD', null, 'INV-88213', null, null)$$,
  'P0001', null,
  'a confirmed item cannot be confirmed again'
);
select lives_ok(
  $$select public.confirm_bill_inbox('91000000-0000-0000-0000-000000000002', '31000000-0000-0000-0000-000000000001',
    '2026-11-02', 41280, 'CAD', null, null, null, 'From the email body')$$,
  'an email item with no file can be confirmed'
);
reset role;

select is(
  (select count(*) from public.bill_files where storage_path = 'inbox/bi-test-1.pdf'),
  1::bigint, 'the uploaded file is linked to the new bill'
);
select is(
  (select count(*) from public.reconciliation_events
    where action = 'create_bill'
      and detail->>'from_inbox' in ('91000000-0000-0000-0000-000000000001', '91000000-0000-0000-0000-000000000002')),
  2::bigint, 'each confirmation writes a create_bill event'
);
select is(
  (select count(*) from public.bill_inbox
    where id in ('91000000-0000-0000-0000-000000000001', '91000000-0000-0000-0000-000000000002')
      and status = 'confirmed' and bill_id is not null),
  2::bigint, 'confirmed items point at their bills'
);

select * from finish();
rollback;
