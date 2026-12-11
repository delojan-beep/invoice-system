-- Breezz expenses: who can see and change the expense tables, and the reconciliation rules.
-- Run with `pnpm test:db`. Each test acts as a user by setting the JWT claims Supabase would send.
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

-- ---------------------------------------------------------------------------
-- Fixtures (as the database owner)
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000000e1', 'exp-e1@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000c1', 'exp-ap1@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000a1', 'exp-acc@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000d1', 'exp-adm@test.local', 'authenticated', 'authenticated');

insert into public.profiles (id, name, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'Expense Employee', 'exp-e1@test.local'),
  ('00000000-0000-0000-0000-0000000000c1', 'Expense Approver', 'exp-ap1@test.local'),
  ('00000000-0000-0000-0000-0000000000a1', 'Expense Accounts', 'exp-acc@test.local'),
  ('00000000-0000-0000-0000-0000000000d1', 'Expense Admin', 'exp-adm@test.local');

insert into public.user_roles (user_id, role) values
  ('00000000-0000-0000-0000-0000000000e1', 'employee'),
  ('00000000-0000-0000-0000-0000000000c1', 'approver'),
  ('00000000-0000-0000-0000-0000000000a1', 'accounts'),
  ('00000000-0000-0000-0000-0000000000d1', 'admin');

insert into public.vendors (id, name, aliases) values
  ('30000000-0000-0000-0000-000000000001', 'Test Cloud Vendor', array['TEST CLOUD']);

insert into public.bills (id, vendor_id, bill_date, amount_minor, currency_code, created_by) values
  ('70000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '2026-11-02', 124000, 'CAD', '00000000-0000-0000-0000-0000000000a1'),
  ('70000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001', '2026-11-03', 9000, 'CAD', '00000000-0000-0000-0000-0000000000a1'),
  ('70000000-0000-0000-0000-000000000003', '30000000-0000-0000-0000-000000000001', '2026-11-04', 5000, 'CAD', '00000000-0000-0000-0000-0000000000a1');

-- A void bill has no matches, so it can be voided directly.
update public.bills set status = 'void' where id = '70000000-0000-0000-0000-000000000002';

insert into public.bank_accounts (id, name, currency_code) values
  ('40000000-0000-0000-0000-000000000001', 'Test Wise', 'CAD');

insert into public.bank_imports (id, bank_account_id, file_name, imported_by) values
  ('50000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 'statement.csv', '00000000-0000-0000-0000-0000000000a1');

insert into public.bank_transactions (id, bank_account_id, import_id, booked_on, description, amount_minor, currency_code, dedupe_key) values
  ('60000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '2026-11-03', 'AWS EMEA', -124000, 'CAD', 'k1'),
  ('60000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '2026-11-05', 'TEST CLOUD CHARGE', -1500, 'CAD', 'k2'),
  ('60000000-0000-0000-0000-000000000003', '40000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '2026-11-06', 'REFUND', 5000, 'CAD', 'k3'),
  ('60000000-0000-0000-0000-000000000004', '40000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '2026-11-07', 'BANK FEE', -1500, 'CAD', 'k4');

insert into public.reconciliation_events (id, action, bill_id) values
  ('80000000-0000-0000-0000-000000000001', 'void_bill', '70000000-0000-0000-0000-000000000002');

-- Acts as a signed-in user at the given assurance level.
create function pg_temp.act_as(uid uuid, aal text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
  perform set_config('role', 'authenticated', true);
end;
$$;

-- Number of rows the signed-in user can see across the expense tables.
create function pg_temp.expense_rows_visible() returns bigint language sql as $$
  select (select count(*) from public.expense_categories)
       + (select count(*) from public.vendors)
       + (select count(*) from public.bills)
       + (select count(*) from public.bill_files)
       + (select count(*) from public.bank_accounts)
       + (select count(*) from public.bank_imports)
       + (select count(*) from public.bank_transactions)
       + (select count(*) from public.reconciliation_matches)
       + (select count(*) from public.reconciliation_events);
$$;

-- Number of inserts the signed-in user is allowed to make, one per table (each one that fails is skipped).
create function pg_temp.inserts_allowed() returns int language plpgsql as $$
declare
  n int := 0;
begin
  begin
    insert into public.expense_categories (name) values (gen_random_uuid()::text);
    n := n + 1;
  exception when others then null;
  end;
  begin
    insert into public.vendors (name) values (gen_random_uuid()::text);
    n := n + 1;
  exception when others then null;
  end;
  begin
    insert into public.bills (vendor_id, bill_date, amount_minor, currency_code, created_by)
    values ('30000000-0000-0000-0000-000000000001', '2026-11-10', 100, 'CAD', auth.uid());
    n := n + 1;
  exception when others then null;
  end;
  begin
    insert into public.bill_files (bill_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
    values ('70000000-0000-0000-0000-000000000001', gen_random_uuid()::text || '/x.pdf', 'x.pdf', 'application/pdf', 100, auth.uid());
    n := n + 1;
  exception when others then null;
  end;
  begin
    insert into public.bank_accounts (name, currency_code) values (gen_random_uuid()::text, 'CAD');
    n := n + 1;
  exception when others then null;
  end;
  begin
    insert into public.bank_imports (bank_account_id, file_name, imported_by)
    values ('40000000-0000-0000-0000-000000000001', 'probe.csv', auth.uid());
    n := n + 1;
  exception when others then null;
  end;
  begin
    insert into public.bank_transactions (bank_account_id, import_id, booked_on, description, amount_minor, currency_code, dedupe_key)
    values ('40000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '2026-11-08', 'probe', -100, 'CAD', gen_random_uuid()::text);
    n := n + 1;
  exception when others then null;
  end;
  begin
    insert into public.reconciliation_events (action) values ('import');
    n := n + 1;
  exception when others then null;
  end;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- Rules that hold for everyone (as the database owner)
-- ---------------------------------------------------------------------------

select throws_ok(
  $$ update public.reconciliation_events set detail = '{"edited": true}' where id = '80000000-0000-0000-0000-000000000001' $$,
  'P0001', 'The audit trail is append-only', 'reconciliation events cannot be edited'
);
select throws_ok(
  $$ delete from public.reconciliation_events where id = '80000000-0000-0000-0000-000000000001' $$,
  'P0001', 'The audit trail is append-only', 'reconciliation events cannot be deleted'
);
select throws_ok(
  $$ insert into public.bank_transactions (bank_account_id, import_id, booked_on, description, amount_minor, currency_code, dedupe_key)
     values ('40000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '2026-11-03', 'AWS EMEA again', -124000, 'CAD', 'k1') $$,
  '23505', null, 'the same bank row (dedupe key) cannot be imported twice into one account'
);

-- ---------------------------------------------------------------------------
-- Employee and approver: no access at all
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000e1', 'aal1');
select is(pg_temp.expense_rows_visible(), 0::bigint, 'an employee sees no expense rows');
select is(pg_temp.inserts_allowed(), 0, 'an employee cannot insert into any expense table');
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000c1', 'aal2');
select is(pg_temp.expense_rows_visible(), 0::bigint, 'an approver sees no expense rows, even with two-factor');
select is(pg_temp.inserts_allowed(), 0, 'an approver cannot insert into any expense table');
reset role;

-- ---------------------------------------------------------------------------
-- Accounts: read, write and the reconciliation rules
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000a1', 'aal2');
-- Count only this file's fixture rows, so leftover rows in a dev database don't change the result.
select is((select count(*) from public.bills where id::text like '70000000-%'), 3::bigint, 'accounts can read every bill');
select is((select count(*) from public.bank_transactions where bank_account_id = '40000000-0000-0000-0000-000000000001'), 4::bigint, 'accounts can read every bank charge');

select lives_ok(
  $$ insert into public.reconciliation_matches (id, transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('90000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000001', 124000, 124000, '00000000-0000-0000-0000-0000000000a1') $$,
  'accounts can match a charge to a bill in full'
);
select is(
  (select status::text from public.bills where id = '70000000-0000-0000-0000-000000000001'),
  'paid', 'the bill is paid once its full amount is matched'
);
select throws_ok(
  $$ insert into public.reconciliation_matches (transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('60000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000003', 1, 1, '00000000-0000-0000-0000-0000000000a1') $$,
  'P0001', null, 'a charge cannot be over-allocated'
);
select throws_ok(
  $$ insert into public.reconciliation_matches (transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('60000000-0000-0000-0000-000000000002', '70000000-0000-0000-0000-000000000001', 1500, 1500, '00000000-0000-0000-0000-0000000000a1') $$,
  'P0001', null, 'a bill cannot be over-allocated'
);
select lives_ok(
  $$ insert into public.reconciliation_matches (id, transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('90000000-0000-0000-0000-000000000002', '60000000-0000-0000-0000-000000000002', '70000000-0000-0000-0000-000000000003', 1500, 1500, '00000000-0000-0000-0000-0000000000a1') $$,
  'one charge can pay part of another bill'
);
select is(
  (select status::text from public.bills where id = '70000000-0000-0000-0000-000000000003'),
  'unpaid', 'a part-paid bill stays unpaid'
);
select throws_ok(
  $$ insert into public.reconciliation_matches (transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('60000000-0000-0000-0000-000000000004', '70000000-0000-0000-0000-000000000002', 1500, 1500, '00000000-0000-0000-0000-0000000000a1') $$,
  'P0001', null, 'a void bill cannot be matched'
);
select throws_ok(
  $$ insert into public.reconciliation_matches (transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('60000000-0000-0000-0000-000000000003', '70000000-0000-0000-0000-000000000003', 1, 1, '00000000-0000-0000-0000-0000000000a1') $$,
  'P0001', null, 'a money-in row cannot be matched to a bill'
);
select lives_ok(
  $$ update public.bank_transactions set no_bill_reason = 'Bank fee' where id = '60000000-0000-0000-0000-000000000004' $$,
  'accounts can mark a charge as no bill needed'
);
select throws_ok(
  $$ insert into public.reconciliation_matches (transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('60000000-0000-0000-0000-000000000004', '70000000-0000-0000-0000-000000000003', 1, 1, '00000000-0000-0000-0000-0000000000a1') $$,
  'P0001', null, 'a charge marked no bill needed cannot be matched'
);
select throws_ok(
  $$ select public.reconcile_set_void('70000000-0000-0000-0000-000000000003', true) $$,
  'P0001', null, 'a bill with matches cannot be voided'
);
select lives_ok(
  $$ delete from public.reconciliation_matches where id = '90000000-0000-0000-0000-000000000001' $$,
  'accounts can unmatch a charge'
);
select is(
  (select status::text from public.bills where id = '70000000-0000-0000-0000-000000000001'),
  'unpaid', 'the bill goes back to unpaid when its match is removed'
);
select lives_ok(
  $$ insert into public.reconciliation_matches (id, transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
     values ('90000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000001', 124000, 124000, '00000000-0000-0000-0000-0000000000a1') $$,
  'the same charge can be matched again'
);
select is(
  (select status::text from public.bills where id = '70000000-0000-0000-0000-000000000001'),
  'paid', 'the bill is paid again after re-matching'
);
select lives_ok(
  $$ select public.reconcile_set_void('70000000-0000-0000-0000-000000000002', false) $$,
  'accounts can unvoid a bill'
);
select is(
  (select status::text from public.bills where id = '70000000-0000-0000-0000-000000000002'),
  'unpaid', 'an unvoided bill comes back as unpaid'
);
select is(pg_temp.inserts_allowed(), 8, 'accounts can insert into every expense table except matches');
reset role;

-- ---------------------------------------------------------------------------
-- Admin: the same access as accounts
-- ---------------------------------------------------------------------------

select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1', 'aal2');
select is(
  (select count(*) from public.bills where id in ('70000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000003')),
  2::bigint, 'admin can read the bills'
);
select is(pg_temp.inserts_allowed(), 8, 'admin can insert into every expense table except matches');
reset role;

select * from finish();
rollback;
