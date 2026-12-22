-- Bills imported automatically from the Telnyx invoices API (src/expenses/telnyx.ts).
-- Nothing else in the inbox rules depends on the source: the file, dedupe key and review rules
-- are the same as for uploads and emails.
alter type public.bill_inbox_source add value if not exists 'api';
