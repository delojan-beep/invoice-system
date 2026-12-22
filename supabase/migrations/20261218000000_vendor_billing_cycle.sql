-- How often a vendor is expected to bill. Replaces the yes/no expected_monthly flag,
-- which stays in place until the code that reads it is gone.
alter table public.vendors
  add column billing_cycle text not null default 'none'
  check (billing_cycle in ('none', 'monthly', 'quarterly', 'yearly'));

update public.vendors set billing_cycle = 'monthly' where expected_monthly;

comment on column public.vendors.expected_monthly is 'Deprecated: use billing_cycle.';

-- When the missing-bill email goes out: ISO weekday (1 = Monday) and time, in each accounts person's timezone.
insert into public.settings (key, value) values
  ('missing_bills_schedule', '{"weekday": 1, "time": "09:00"}')
on conflict (key) do nothing;
