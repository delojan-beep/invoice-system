-- Projects, part 2 of the total spend plan: a supplier bill can be booked to one project, so the
-- Projects and Spend pages can show what each project costs. Accounts and admin only.
-- Projects are archived, never deleted: there is no delete policy. Existing bills start with no project.

-- ---------------------------------------------------------------------------
-- Projects
-- ---------------------------------------------------------------------------

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Names are unique ignoring capitals and surrounding spaces.
create unique index projects_name_key on public.projects (lower(trim(name)));

create trigger projects_updated_at before update on public.projects
  for each row execute function public.set_updated_at();

alter table public.bills add column project_id uuid references public.projects (id);
create index bills_project_idx on public.bills (project_id);

-- ---------------------------------------------------------------------------
-- Audit: the activity log only accepts a fixed list of actions. Add the two project actions.
-- ---------------------------------------------------------------------------

alter table public.reconciliation_events drop constraint reconciliation_events_action_check;
alter table public.reconciliation_events add constraint reconciliation_events_action_check check (action in (
  'import', 'match', 'unmatch', 'mark_no_bill', 'clear_no_bill', 'void_bill', 'unvoid_bill',
  'create_bill', 'update_bill', 'add_bill_file', 'remove_bill_file', 'save_vendor', 'save_bank_account',
  'save_project', 'archive_project'
));

-- ---------------------------------------------------------------------------
-- Row-level security: accounts and admins can read, add, rename and archive. No delete.
-- ---------------------------------------------------------------------------

alter table public.projects enable row level security;

create policy "accounts and admins read projects" on public.projects
  for select to authenticated using (public.can_manage_expenses());
create policy "accounts and admins add projects" on public.projects
  for insert to authenticated with check (public.can_manage_expenses());
create policy "accounts and admins update projects" on public.projects
  for update to authenticated using (public.can_manage_expenses()) with check (public.can_manage_expenses());

revoke all on public.projects from anon;
revoke delete on public.projects from authenticated;

-- ---------------------------------------------------------------------------
-- confirm_bill_inbox takes an optional project. The old signature is dropped first, so there is
-- only one version and calls without p_project still resolve to this one (the new parameter has a default).
-- Body is the same as in 20261213000000_bill_inbox.sql, plus the project on the bill.
-- ---------------------------------------------------------------------------

drop function public.confirm_bill_inbox(uuid, uuid, date, bigint, text, date, text, uuid, text);

create function public.confirm_bill_inbox(
  p_inbox uuid,
  p_vendor uuid,
  p_bill_date date,
  p_amount_minor bigint,
  p_currency text,
  p_due_date date default null,
  p_reference text default null,
  p_category uuid default null,
  p_notes text default null,
  p_project uuid default null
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

  insert into public.bills (vendor_id, category_id, bill_date, due_date, reference, amount_minor, currency_code, notes, created_by, project_id)
  values (p_vendor, p_category, p_bill_date, p_due_date, nullif(trim(p_reference), ''), p_amount_minor, p_currency,
    nullif(trim(p_notes), ''), auth.uid(), p_project)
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

revoke execute on function public.confirm_bill_inbox(uuid, uuid, date, bigint, text, date, text, uuid, text, uuid) from public, anon;
grant execute on function public.confirm_bill_inbox(uuid, uuid, date, bigint, text, date, text, uuid, text, uuid) to authenticated;
