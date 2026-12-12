-- Bills inbox, email-in (part B): a body-only email is one row, and a re-delivered email is not
-- stored twice. Runs as the database owner, so only the table rules are tested.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

-- A body-only email is allowed: no file, just the text.
select lives_ok(
  $$insert into public.bill_inbox (id, source, email_from, email_subject, email_message_id, email_text)
    values ('92000000-0000-0000-0000-000000000001', 'email', 'billing@vendor.test', 'November invoice',
      'bi-email-msg-1', 'Total due 412.80 USD')$$,
  'an email with only its body text is one inbox item'
);

-- The same email delivered again (same message ID, body only) is refused.
select throws_ok(
  $$insert into public.bill_inbox (source, email_from, email_message_id, email_text)
    values ('email', 'billing@vendor.test', 'bi-email-msg-1', 'Total due 412.80 USD')$$,
  '23505', null,
  'a re-delivered body-only email cannot make a second item'
);

-- An email with a PDF: one item per file name.
select lives_ok(
  $$insert into public.bill_inbox (source, email_from, email_message_id, storage_path, file_name, mime_type, size_bytes)
    values ('email', 'billing@vendor.test', 'bi-email-msg-2', 'inbox/bi-email-a.pdf', 'invoice.pdf', 'application/pdf', 100)$$,
  'an email attachment is one inbox item'
);

-- The same attachment delivered again is refused.
select throws_ok(
  $$insert into public.bill_inbox (source, email_from, email_message_id, storage_path, file_name, mime_type, size_bytes)
    values ('email', 'billing@vendor.test', 'bi-email-msg-2', 'inbox/bi-email-b.pdf', 'invoice.pdf', 'application/pdf', 100)$$,
  '23505', null,
  'a re-delivered attachment cannot make a second item'
);

select * from finish();
rollback;
