-- Breezz expenses, phase 1: supplier bills, bank statement imports and reconciliation.
-- Only accounts and admins can read or write these tables. Amounts are integer minor
-- units in the row's own currency (same convention as the invoice tables).
-- Bank charges are signed: negative = money out, positive = money in.

create type public.bill_status as enum ('unpaid', 'paid', 'void');

-- Whether the signed-in user may manage expenses. Same two-factor rule as the other staff roles.
create function public.can_manage_expenses() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.has_role('accounts') or public.has_role('admin');
$$;

create function private.require_expenses_role() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_manage_expenses() then
    raise exception 'Only accounts or an admin can do this' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Categories and vendors
-- ---------------------------------------------------------------------------

create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);

insert into public.expense_categories (name) values
  ('Software & subscriptions'),
  ('Cloud hosting'),
  ('Rent & utilities'),
  ('Travel'),
  ('Professional services'),
  ('Bank fees'),
  ('Other');

create table public.vendors (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  -- Strings that appear on bank statements for this vendor (e.g. 'AMZN WEB SERVICES').
  aliases text[] not null default '{}',
  default_category_id uuid references public.expense_categories (id),
  expected_monthly boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index vendors_name_key on public.vendors (lower(name));

create trigger vendors_updated_at before update on public.vendors
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Bills
-- ---------------------------------------------------------------------------

create table public.bills (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.vendors (id),
  category_id uuid references public.expense_categories (id),
  bill_date date not null,
  due_date date,
  reference text, -- the supplier's invoice number
  amount_minor bigint not null check (amount_minor > 0),
  currency_code text not null references public.currencies (code),
  -- Set by the database from the matches, except 'void' which is set by hand and is sticky.
  status public.bill_status not null default 'unpaid',
  notes text,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index bills_vendor_idx on public.bills (vendor_id);
create index bills_bill_date_idx on public.bills (bill_date);

create trigger bills_updated_at before update on public.bills
  for each row execute function public.set_updated_at();

create table public.bill_files (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.bills (id) on delete cascade,
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  uploaded_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

create index bill_files_bill_idx on public.bill_files (bill_id);

-- ---------------------------------------------------------------------------
-- Bank accounts, imports and transactions
-- ---------------------------------------------------------------------------

create table public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  currency_code text not null references public.currencies (code),
  -- The saved CSV column mapping for this account (see src/domain/bank-import/mapping.ts).
  csv_mapping jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger bank_accounts_updated_at before update on public.bank_accounts
  for each row execute function public.set_updated_at();

create table public.bank_imports (
  id uuid primary key default gen_random_uuid(),
  bank_account_id uuid not null references public.bank_accounts (id),
  source text not null default 'csv' check (source in ('csv', 'pdf')),
  file_name text not null,
  rows_total integer not null default 0 check (rows_total >= 0),
  rows_imported integer not null default 0 check (rows_imported >= 0),
  rows_duplicate integer not null default 0 check (rows_duplicate >= 0),
  rows_auto_flagged integer not null default 0 check (rows_auto_flagged >= 0),
  imported_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

create index bank_imports_account_idx on public.bank_imports (bank_account_id, created_at);

create table public.bank_transactions (
  id uuid primary key default gen_random_uuid(),
  bank_account_id uuid not null references public.bank_accounts (id),
  import_id uuid not null references public.bank_imports (id),
  booked_on date not null,
  description text not null,
  counterparty text,
  reference text,
  external_id text,
  amount_minor bigint not null check (amount_minor <> 0),
  currency_code text not null references public.currencies (code),
  dedupe_key text not null,
  no_bill_reason text check (no_bill_reason is null or length(trim(no_bill_reason)) > 0),
  -- Set when this money-out is an employee payout (matched on the Wise transfer ID).
  payment_id uuid references public.payments (id),
  created_at timestamptz not null default now(),
  unique (bank_account_id, dedupe_key)
);

create index bank_transactions_booked_idx on public.bank_transactions (booked_on);
create index bank_transactions_import_idx on public.bank_transactions (import_id);

-- ---------------------------------------------------------------------------
-- Matches: one charge can pay several bills; one bill can be paid by several charges.
-- ---------------------------------------------------------------------------

create table public.reconciliation_matches (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.bank_transactions (id) on delete cascade,
  bill_id uuid not null references public.bills (id),
  charge_amount_minor bigint not null check (charge_amount_minor > 0), -- in the charge's currency
  bill_amount_minor bigint not null check (bill_amount_minor > 0), -- in the bill's currency
  matched_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

create index reconciliation_matches_transaction_idx on public.reconciliation_matches (transaction_id);
create index reconciliation_matches_bill_idx on public.reconciliation_matches (bill_id);

-- Audit trail of reconciliation. Append-only.
create table public.reconciliation_events (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles (id),
  action text not null check (action in (
    'import', 'match', 'unmatch', 'mark_no_bill', 'clear_no_bill', 'void_bill', 'unvoid_bill',
    'create_bill', 'update_bill', 'add_bill_file', 'remove_bill_file', 'save_vendor', 'save_bank_account'
  )),
  transaction_id uuid references public.bank_transactions (id),
  bill_id uuid references public.bills (id),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index reconciliation_events_transaction_idx on public.reconciliation_events (transaction_id, created_at);
create index reconciliation_events_bill_idx on public.reconciliation_events (bill_id, created_at);

create trigger reconciliation_events_append_only before update or delete on public.reconciliation_events
  for each row execute function public.reject_audit_change();

-- ---------------------------------------------------------------------------
-- Allocation rules
-- ---------------------------------------------------------------------------

-- Matches may only be written through the rules below. Locks the charge and the bill
-- so two concurrent matches cannot both pass the check and over-allocate.
create function public.reconciliation_matches_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  t public.bank_transactions%rowtype;
  b public.bills%rowtype;
  charge_used bigint;
  bill_used bigint;
begin
  select * into t from public.bank_transactions where id = new.transaction_id for update;
  select * into b from public.bills where id = new.bill_id for update;

  if t.id is null or b.id is null then
    raise exception 'The charge or the bill does not exist';
  end if;
  if t.amount_minor >= 0 then
    raise exception 'Only money-out charges can be matched to a bill';
  end if;
  if t.no_bill_reason is not null then
    raise exception 'This charge is marked as no bill needed. Clear that first.';
  end if;
  if b.status = 'void' then
    raise exception 'A void bill cannot be matched';
  end if;

  select coalesce(sum(charge_amount_minor), 0) into charge_used
  from public.reconciliation_matches
  where transaction_id = new.transaction_id and id is distinct from new.id;
  if charge_used + new.charge_amount_minor > abs(t.amount_minor) then
    raise exception 'Only % is left to allocate on this charge', abs(t.amount_minor) - charge_used;
  end if;

  select coalesce(sum(bill_amount_minor), 0) into bill_used
  from public.reconciliation_matches
  where bill_id = new.bill_id and id is distinct from new.id;
  if bill_used + new.bill_amount_minor > b.amount_minor then
    raise exception 'Only % is left to pay on this bill', b.amount_minor - bill_used;
  end if;

  return new;
end;
$$;

create trigger reconciliation_matches_guard before insert or update on public.reconciliation_matches
  for each row execute function public.reconciliation_matches_guard();

-- Recomputes a bill's paid or unpaid status whenever its matches change.
create function public.reconciliation_matches_refresh() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  p_bill uuid;
begin
  p_bill := case when tg_op = 'DELETE' then old.bill_id else new.bill_id end;
  update public.bills set status = status where id = p_bill;
  return null;
end;
$$;

create trigger reconciliation_matches_refresh after insert or update or delete on public.reconciliation_matches
  for each row execute function public.reconciliation_matches_refresh();

-- A bill's status: 'void' is set by hand and is sticky. Otherwise it follows the matches.
-- Voiding is refused while anything is matched, and the amount cannot drop below what is matched.
create function public.bills_status_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  paid bigint;
begin
  if tg_op = 'INSERT' then
    new.status := 'unpaid';
    return new;
  end if;

  if new.status = 'void' and old.status <> 'void' then
    if exists (select 1 from public.reconciliation_matches where bill_id = old.id) then
      raise exception 'Unmatch the charges on this bill before voiding it';
    end if;
    return new;
  end if;

  if new.status = 'void' then
    return new;
  end if;

  paid := coalesce((select sum(bill_amount_minor) from public.reconciliation_matches where bill_id = new.id), 0);
  if paid > new.amount_minor then
    raise exception 'The bill cannot be below the % already matched to it', paid;
  end if;

  new.status := case when paid > 0 and paid = new.amount_minor then 'paid' else 'unpaid' end;
  return new;
end;
$$;

create trigger bills_status_guard before insert or update on public.bills
  for each row execute function public.bills_status_guard();

-- Charges: the amount cannot drop below what is allocated, and a charge with matches
-- cannot be marked as no bill needed (or become a money-in).
create function public.bank_transactions_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  allocated bigint;
begin
  allocated := coalesce((select sum(charge_amount_minor) from public.reconciliation_matches where transaction_id = old.id), 0);
  if allocated = 0 then
    return new;
  end if;
  if new.no_bill_reason is not null then
    raise exception 'Unmatch this charge before marking it no bill needed';
  end if;
  if new.amount_minor >= 0 or abs(new.amount_minor) < allocated then
    raise exception 'This charge already has % allocated to bills', allocated;
  end if;
  return new;
end;
$$;

create trigger bank_transactions_guard before update on public.bank_transactions
  for each row execute function public.bank_transactions_guard();

-- ---------------------------------------------------------------------------
-- Mutations. Each one changes the data and writes its audit event in one transaction.
-- Accounts and admins only; the table rules above still apply.
-- ---------------------------------------------------------------------------

create function public.reconcile_import(
  p_bank_account uuid,
  p_file_name text,
  p_source text,
  p_rows jsonb,
  p_mapping jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_import uuid;
  v_inserted integer;
  v_flagged integer;
  v_total integer := jsonb_array_length(p_rows);
begin
  perform private.require_expenses_role();

  insert into public.bank_imports (bank_account_id, source, file_name, rows_total, imported_by)
  values (p_bank_account, p_source, p_file_name, v_total, auth.uid())
  returning id into v_import;

  with inserted as (
    insert into public.bank_transactions (
      bank_account_id, import_id, booked_on, description, counterparty, reference, external_id,
      amount_minor, currency_code, dedupe_key, no_bill_reason, payment_id
    )
    select
      p_bank_account, v_import, r.booked_on, r.description, r.counterparty, r.reference, r.external_id,
      r.amount_minor, r.currency_code, r.dedupe_key, r.no_bill_reason, r.payment_id
    from jsonb_to_recordset(p_rows) as r(
      booked_on date, description text, counterparty text, reference text, external_id text,
      amount_minor bigint, currency_code text, dedupe_key text, no_bill_reason text, payment_id uuid
    )
    on conflict (bank_account_id, dedupe_key) do nothing
    returning payment_id
  )
  select count(*), count(payment_id) into v_inserted, v_flagged from inserted;

  update public.bank_imports
  set rows_imported = v_inserted,
      rows_duplicate = v_total - v_inserted,
      rows_auto_flagged = v_flagged
  where id = v_import;

  if p_mapping is not null then
    update public.bank_accounts set csv_mapping = p_mapping where id = p_bank_account;
  end if;

  insert into public.reconciliation_events (actor_id, action, detail)
  values (auth.uid(), 'import', jsonb_build_object(
    'import_id', v_import, 'file_name', p_file_name,
    'rows_imported', v_inserted, 'rows_duplicate', v_total - v_inserted, 'rows_auto_flagged', v_flagged
  ));

  return jsonb_build_object('import_id', v_import, 'rows_imported', v_inserted,
    'rows_duplicate', v_total - v_inserted, 'rows_auto_flagged', v_flagged);
end;
$$;

create function public.reconcile_match(
  p_transaction uuid,
  p_bill uuid,
  p_charge_minor bigint,
  p_bill_minor bigint
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  perform private.require_expenses_role();

  insert into public.reconciliation_matches (transaction_id, bill_id, charge_amount_minor, bill_amount_minor, matched_by)
  values (p_transaction, p_bill, p_charge_minor, p_bill_minor, auth.uid())
  returning id into v_id;

  insert into public.reconciliation_events (actor_id, action, transaction_id, bill_id, detail)
  values (auth.uid(), 'match', p_transaction, p_bill,
    jsonb_build_object('match_id', v_id, 'charge_amount_minor', p_charge_minor, 'bill_amount_minor', p_bill_minor));

  return v_id;
end;
$$;

create function public.reconcile_unmatch(p_match uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.reconciliation_matches%rowtype;
begin
  perform private.require_expenses_role();

  select * into m from public.reconciliation_matches where id = p_match;
  if m.id is null then
    raise exception 'That match no longer exists';
  end if;

  delete from public.reconciliation_matches where id = p_match;

  insert into public.reconciliation_events (actor_id, action, transaction_id, bill_id, detail)
  values (auth.uid(), 'unmatch', m.transaction_id, m.bill_id,
    jsonb_build_object('match_id', m.id, 'charge_amount_minor', m.charge_amount_minor, 'bill_amount_minor', m.bill_amount_minor));
end;
$$;

create function public.reconcile_set_no_bill(p_transaction uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  perform private.require_expenses_role();
  if reason is null then
    raise exception 'Give a reason for not needing a bill';
  end if;

  update public.bank_transactions set no_bill_reason = reason where id = p_transaction;
  if not found then
    raise exception 'That charge no longer exists';
  end if;

  insert into public.reconciliation_events (actor_id, action, transaction_id, detail)
  values (auth.uid(), 'mark_no_bill', p_transaction, jsonb_build_object('reason', reason));
end;
$$;

create function public.reconcile_clear_no_bill(p_transaction uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  old_reason text;
begin
  perform private.require_expenses_role();

  select no_bill_reason into old_reason from public.bank_transactions where id = p_transaction;
  update public.bank_transactions set no_bill_reason = null where id = p_transaction;

  insert into public.reconciliation_events (actor_id, action, transaction_id, detail)
  values (auth.uid(), 'clear_no_bill', p_transaction, jsonb_build_object('reason', old_reason));
end;
$$;

create function public.reconcile_set_void(p_bill uuid, p_void boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_expenses_role();

  if p_void then
    update public.bills set status = 'void' where id = p_bill and status <> 'void';
  else
    -- Leaving void: the trigger puts the bill back to paid or unpaid from its matches.
    update public.bills set status = 'unpaid' where id = p_bill and status = 'void';
  end if;
  if not found then
    raise exception 'That bill is already in the state you asked for, or no longer exists';
  end if;

  insert into public.reconciliation_events (actor_id, action, bill_id)
  values (auth.uid(), case when p_void then 'void_bill' else 'unvoid_bill' end, p_bill);
end;
$$;

revoke execute on function public.reconcile_import(uuid, text, text, jsonb, jsonb) from public, anon;
revoke execute on function public.reconcile_match(uuid, uuid, bigint, bigint) from public, anon;
revoke execute on function public.reconcile_unmatch(uuid) from public, anon;
revoke execute on function public.reconcile_set_no_bill(uuid, text) from public, anon;
revoke execute on function public.reconcile_clear_no_bill(uuid) from public, anon;
revoke execute on function public.reconcile_set_void(uuid, boolean) from public, anon;
grant execute on function public.reconcile_import(uuid, text, text, jsonb, jsonb) to authenticated;
grant execute on function public.reconcile_match(uuid, uuid, bigint, bigint) to authenticated;
grant execute on function public.reconcile_unmatch(uuid) to authenticated;
grant execute on function public.reconcile_set_no_bill(uuid, text) to authenticated;
grant execute on function public.reconcile_clear_no_bill(uuid) to authenticated;
grant execute on function public.reconcile_set_void(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Row-level security: accounts and admins only, for every operation.
-- ---------------------------------------------------------------------------

alter table public.expense_categories enable row level security;
alter table public.vendors enable row level security;
alter table public.bills enable row level security;
alter table public.bill_files enable row level security;
alter table public.bank_accounts enable row level security;
alter table public.bank_imports enable row level security;
alter table public.bank_transactions enable row level security;
alter table public.reconciliation_matches enable row level security;
alter table public.reconciliation_events enable row level security;

create policy "accounts and admins manage expense categories" on public.expense_categories
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins manage vendors" on public.vendors
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins manage bills" on public.bills
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins manage bill files" on public.bill_files
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins manage bank accounts" on public.bank_accounts
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins manage bank imports" on public.bank_imports
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins manage bank transactions" on public.bank_transactions
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins manage reconciliation matches" on public.reconciliation_matches
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());
create policy "accounts and admins read reconciliation events" on public.reconciliation_events
  for select to authenticated using (public.can_manage_expenses());
create policy "accounts and admins add reconciliation events" on public.reconciliation_events
  for insert to authenticated with check (public.can_manage_expenses());

-- ---------------------------------------------------------------------------
-- Private storage for bill files (same limits as receipts). Accounts and admins only.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bill-files', 'bill-files', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png']);

-- Files live in <bill id>/<unique name>, so the folder must be a bill that exists.
create policy "accounts and admins read bill files" on storage.objects
  for select to authenticated
  using (bucket_id = 'bill-files' and public.can_manage_expenses());

create policy "accounts and admins upload bill files" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'bill-files'
    and public.can_manage_expenses()
    and exists (select 1 from public.bills b where b.id::text = (storage.foldername(name))[1])
  );

create policy "accounts and admins delete bill files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'bill-files' and public.can_manage_expenses());
