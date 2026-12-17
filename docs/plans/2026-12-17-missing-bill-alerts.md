# Missing-bill alerts (phase 3)

Status: draft for approval, 2026-12-17.

## Goal

Every Monday, accounts gets a short email listing bills that should exist but don't, so nothing slips through before month-end. The same list is shown on the Reconcile screen.

## Decisions already made

- **Both lists go in one email:**
  1. **Expected monthly bills missing:** vendors ticked "expected monthly" (on the Vendors page) that have no bill dated in last month. Voided bills don't count.
  2. **Charges without a bill:** bank charges older than 7 days that aren't matched to a bill, aren't marked "no bill needed", and aren't employee payouts.
- **When:** weekly, Monday from 09:00 in each recipient's own timezone. No email when both lists are empty.
- **Who:** everyone with the **accounts** role.

## How it works

1. **New cron job `missing_bills`**, added to the existing every-15-minutes `/api/cron` list. It runs on its own, so a failure doesn't stop the other jobs.
   - For each accounts user, it is due from Monday 09:00 local time onwards. A new `isWeeklyDue` helper in `src/jobs/clock.ts` handles this, with tests.
   - The email is claimed through the existing `sendOnce` with the period key `YYYY-Www`, the ISO week in the recipient's timezone. Running late or twice can never send a second email that week.
2. **"Last month"** is the calendar month before the recipient's local date. A vendor created after that month ended is skipped, because it couldn't have had a bill then.
3. **Pure logic in `src/domain/missing-bills.ts`**, with unit tests:
   - which expected vendors are missing a bill for a month
   - which charges are old enough and still need a bill
   - the ISO week key
4. **The email**, written as a new template in `src/email/templates.ts` with tests. The subject is "Missing bills: 2 vendors, 3 charges".
   - The two lists show the vendor name with the month, and the charge date with its description and amount.
   - Each list links to the Reconcile screen.
   - The admin's optional email note is supported, as for the other emails.
5. **On screen:** the Reconcile page gets a "Bills expected but missing" card listing the vendors from list 1. List 2 already appears there as "Charges without a bill".

## Files

- New:
  - `src/domain/missing-bills.ts`
  - `src/domain/missing-bills.test.ts`
- Changed:
  - `src/jobs/jobs.ts` and `src/jobs/clock.ts` (and `clock.test.ts`)
  - `src/email/templates.ts` and `templates.test.ts`
  - `src/email/notify.ts` (new type `missing_bills`)
  - the Reconcile page under `app/(app)/expenses/`
- **No database change** is expected. The notification log takes any type name; this is checked during the build.

## Checks

1. Unit tests for:
   - the weekly due time across timezones, including a Monday that starts in one timezone but not another
   - the ISO week key at year end
   - month boundaries
   - a vendor created after last month
   - charge age, matched charges, "no bill needed" charges and employee payouts
2. Test, type-check, lint and build.
3. A local run of the cron job with test data. The email is captured by the local mail catcher, not sent. Running it twice in the same week must send only one email.
4. A browser check of the Reconcile card at 375 and 1440 px in light and dark mode.

## Not in this phase

- Choosing the day and time in Settings (it is fixed at Monday 09:00 for now).
- Alerts for vendors billed less often than monthly (quarterly or yearly).
- Sending the alert to admins as well.

## Estimate

About half a day.

## What you need to do for it to be useful

On **Expenses → Vendors**, tick "expected monthly" for vendors that bill every month, such as Telnyx, Meta and Google Workspace. List 1 only covers ticked vendors.
