-- Bills inbox, part A (auto-read) with the tables ready for part B (email-in).
-- A bill read from an upload or an email waits here until accounts confirm it. Only then does
-- it become a row in public.bills (see confirm_bill_inbox). Accounts and admin only.

create type public.bill_inbox_status as enum ('reading', 'ready', 'failed', 'confirmed', 'discarded');
create type public.bill_inbox_source as enum ('upload', 'email');

create table public.bill_inbox (
  id uuid primary key default gen_random_uuid(),
  source public.bill_inbox_source not null,
  status public.bill_inbox_status not null default 'reading',
  -- How many times reading has started. Counted when an attempt starts, so a crash still counts.
  attempts integer not null default 0 check (attempts >= 0),

  -- The file, in the private bill-files bucket under inbox/. All four are set or all are null.
  storage_path text unique,
  file_name text,
  mime_type text check (mime_type is null or mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes integer check (size_bytes is null or (size_bytes > 0 and size_bytes <= 10485760)),

  -- Email details (part B). The body is kept when the bill arrives as the email text itself.
  email_from text,
  email_subject text,
  email_message_id text,
  email_text text check (email_text is null or length(trim(email_text)) > 0),

  -- What the reader found. Each field is optional: the reader returns null when it is not shown.
  vendor_name text,
  bill_date date,
  due_date date,
  reference text,
  amount_minor bigint check (amount_minor is null or amount_minor > 0),
  currency_code text references public.currencies (code),

  error text,
  bill_id uuid references public.bills (id),
  created_by uuid references public.profiles (id), -- null for email
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint bill_inbox_file_all_or_none check (
    (storage_path is null and file_name is null and mime_type is null and size_bytes is null)
    or (storage_path is not null and file_name is not null and mime_type is not null and size_bytes is not null)
  ),
  constraint bill_inbox_has_content check (storage_path is not null or email_text is not null),
  constraint bill_inbox_upload_has_file check (source <> 'upload' or storage_path is not null),
  constraint bill_inbox_confirmed_has_bill check (status <> 'confirmed' or bill_id is not null),
  constraint bill_inbox_amount_needs_currency check (amount_minor is null or currency_code is not null)
);

create index bill_inbox_status_idx on public.bill_inbox (status, updated_at);
create index bill_inbox_created_idx on public.bill_inbox (created_at desc);

-- A re-delivered email must not create a second item. Attachments are told apart by file name;
-- a body-only email (no file name) is unique by message ID alone.
create unique index bill_inbox_email_key on public.bill_inbox (email_message_id, coalesce(file_name, ''))
  where email_message_id is not null;

create trigger bill_inbox_updated_at before update on public.bill_inbox
  for each row execute function public.set_updated_at();

alter table public.bill_inbox enable row level security;

create policy "accounts and admins manage bill inbox" on public.bill_inbox
  for all to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());

-- Confirms an inbox item: creates the bill, links the file to it, and writes the audit events.
-- The file is linked, not moved: storage rules do not allow moving objects between folders.
-- Vendor and amount are checked by the caller; the bill's own table rules still apply.
create function public.confirm_bill_inbox(
  p_inbox uuid,
  p_vendor uuid,
  p_bill_date date,
  p_amount_minor bigint,
  p_currency text,
  p_due_date date default null,
  p_reference text default null,
  p_category uuid default null,
  p_notes text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  item public.bill_inbox%rowtype;
  v_bill uuid;
begin
  perform private.require_expenses_role();

  -- Locks the item so a double click cannot create two bills.
  select * into item from public.bill_inbox where id = p_inbox for update;
  if item.id is null then
    raise exception 'That item is no longer in the inbox';
  end if;
  if item.status not in ('ready', 'failed') then
    raise exception 'This item is still being read, or it has already been dealt with';
  end if;

  insert into public.bills (vendor_id, category_id, bill_date, due_date, reference, amount_minor, currency_code, notes, created_by)
  values (p_vendor, p_category, p_bill_date, p_due_date, nullif(trim(p_reference), ''), p_amount_minor, p_currency,
    nullif(trim(p_notes), ''), auth.uid())
  returning id into v_bill;

  if item.storage_path is not null then
    insert into public.bill_files (bill_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
    values (v_bill, item.storage_path, item.file_name, item.mime_type, item.size_bytes, auth.uid());

    insert into public.reconciliation_events (actor_id, action, bill_id, detail)
    values (auth.uid(), 'add_bill_file', v_bill, jsonb_build_object('file_name', item.file_name, 'from_inbox', p_inbox));
  end if;

  update public.bill_inbox set status = 'confirmed', bill_id = v_bill where id = p_inbox;

  insert into public.reconciliation_events (actor_id, action, bill_id, detail)
  values (auth.uid(), 'create_bill', v_bill, jsonb_build_object(
    'amount_minor', p_amount_minor, 'currency', p_currency, 'from_inbox', p_inbox
  ));

  return v_bill;
end;
$$;

revoke execute on function public.confirm_bill_inbox(uuid, uuid, date, bigint, text, date, text, uuid, text) from public, anon;
grant execute on function public.confirm_bill_inbox(uuid, uuid, date, bigint, text, date, text, uuid, text) to authenticated;

-- Uploads land in inbox/ before the row exists. Accounts and admin only, like the other bill files.
-- (The existing insert rule only accepts a folder that is a bill id, so inbox/ needs its own rule.)
create policy "accounts and admins upload bill inbox files" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'bill-files'
    and public.can_manage_expenses()
    and (storage.foldername(name))[1] = 'inbox'
  );
