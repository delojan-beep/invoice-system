# Breezz expenses and bank reconciliation: plan

Status: draft, waiting for approval. Date: 2026-12-12.

## Goal

Collect every Breezz supplier bill (AWS, Google, rent, subscriptions) in the invoice system. Match each bill to the bank or card charge that paid it, and flag anything that doesn't match.

## Decisions so far

- Add this to the existing invoice system. It is not a separate app.
- Version 1 imports bank statements by CSV upload. There is no live bank connection.
- Only supplier bills get matched. Employee invoices stay as they are.
- Only the `accounts` and `admin` roles can see bank data and do the matching.
- Banks: Wise Business, one other bank (name to come), and maybe more. Any CSV layout is supported through a column-mapping step, with a built-in preset for Wise.
- Extras in scope: auto-read bills, spend reports, email-in bills, missing-bill alerts.

## Assumptions to confirm

1. **Breezz is the only company the bills belong to.** Invoice numbers are prefixed `QN-EMP`, which suggests the app belongs to QNetwork. If bills can belong to more than one company, the first migration needs a `company` column.
2. **Wise payouts to employees are ignored automatically.** The Wise statement will list every employee payout. These are matched against `payments.wise_transfer_id` and marked "employee payout, no bill needed", so they don't flood the unmatched list. This needs one real Wise CSV export to confirm which column holds the transfer ID.

## Worked example

1. On 3 Nov, the Wise statement shows a charge: `AWS EMEA, −1,240.00 USD`.
2. Accounts uploads the AWS November bill PDF: vendor AWS, date 2 Nov, 1,240.00 USD.
3. The app suggests a match: same amount, the date is 1 day apart, and the vendor name is similar.
4. Accounts clicks **Match**. The charge and the bill both show as matched.
5. A 15.00 USD charge from `NOTION LABS` has no bill. It stays in the **Charges without a bill** list until someone uploads the bill or marks it "no bill needed: <reason>".

## Phases

Each phase can be shipped and used on its own.

### Phase 1: bills, CSV import, matching, export (core)

**Database** (new migrations after `20261106000000`; amounts use the existing `_minor` bigint and currency foreign-key style):

- `vendors`: name, aliases (the strings that appear on bank statements), default category, "expected monthly" flag.
- `expense_categories`.
- `bills`: vendor, bill date, due date, amount, currency, category, status (unpaid / paid / void), notes, created by.
- `bill_files`: stored in a private storage bucket, with the same PDF/JPEG/PNG and 10 MB limits as receipts.
- `bank_accounts`: name, currency, saved CSV column mapping.
- `bank_imports`: one row per uploaded CSV file.
- `bank_transactions`: date, description, amount, currency, reference, and a dedupe key so that re-uploading overlapping statements never doubles a charge. Also holds a "no bill needed" reason.
- `reconciliation_matches`: links charges to bills with an allocated amount. One charge can pay several bills, and one bill can be paid in parts.
- `reconciliation_events`: an append-only audit log, like `approval_events`.
- RLS: only `accounts` and `admin`. pgTAP tests in `supabase/tests/database/`.

**Screens** (reusing the Ledger components and tokens, no new theme):

- **Bills:** list, upload, edit.
- **Bank:** upload CSV, then map columns (with a Wise preset and a choice of debit/credit sign convention), then preview, then import.
- **Reconcile:** two lists, *Charges without a bill* and *Bills not paid*, with suggested matches and Match / Unmatch / No bill needed actions.
- **Export:** a CSV of bills and charges with their match status, for the accountant.

**Matching rule:** same amount (with a small tolerance when the currencies differ), dates within 7 days, and the vendor name or an alias appears in the bank description. Matches are only suggested; a person always confirms them.

**Time:** about 2–3 days of build and review.

### Phase 1b: PDF bank statements (approved 2026-12-12; needs an API key)

- Upload a PDF statement and Claude reads the rows (date, description, amount). You check them on the same preview screen as CSV, then import.
- It works for any bank and for scanned PDFs. It uses the same service as phase 4, at a cost of a few cents per statement.
- Built right after phase 1 ships. CSV goes first.

### Phase 2: spend reports

- Spend by vendor, category and month, converted to the base currency using the existing `exchange_rates`.
- **Precondition:** confirm that rates are actually fetched in production. `FX_PROVIDER` must be set in Vercel, and migration `20261105000000` must be applied to the live database. Neither was confirmed in the last session.

**Time:** about half a day.

### Phase 3: missing-bill alerts

- A vendor marked "expected monthly" with a charge this month but no bill gets flagged on the Reconcile screen and in a weekly email to accounts.
- This runs on the existing `/api/cron` job and is deduplicated through `notification_logs`. Email goes through the existing Resend transport.

**Time:** about half a day.

### Phase 4: auto-read bills (needs separate approval)

- Upload a PDF or photo and Claude reads the vendor, date, amount and currency. The result is a pre-filled draft that a person confirms.
- This is a new external service with an API key and a cost per bill. Pricing and the Vercel Hobby function time limit get checked before this phase starts.

**Time:** about 1 day.

### Phase 5: email-in bills (needs separate approval; depends on phase 4)

- Forward a bill to an address like `bills@<domain>` and a draft bill appears.
- This needs an inbound-email provider and DNS (MX) changes on the domain, which you make. Whether Resend can receive email is still to be checked.
- Security: the webhook signature is verified, and only allowlisted senders are accepted.

**Time:** about 1 day, plus DNS setup.

## Needs your approval

- **Navigation change:** a new **Expenses** section (Bills, Bank, Reconcile, Reports) for `accounts` and `admin`.
- **New services:** phase 4 (an AI API key and its cost) and phase 5 (inbound email and DNS), each approved before it starts.

## Before the build starts

- Commit the 17 pending changes on `ui-redesign` (sessions, 2FA reset). These are unrelated work.
- The new work then goes on a fresh branch from `main`, for example `breezz-expenses`.
- Send one real CSV export from each bank (Wise plus the other bank). These files are used only to read the column headers and are never committed. Tests use made-up files with the same headers.

## How it will be tested

- Unit tests for CSV parsing (each preset, sign conventions, dedupe) and for the matching rule.
- pgTAP tests checking that only `accounts` and `admin` can read or write the new tables.
- A browser check at 375, 768 and 1440 px in light and dark mode, plus a keyboard walk through import, match and export.
