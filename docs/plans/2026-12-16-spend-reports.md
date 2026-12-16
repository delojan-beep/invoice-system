# Spend reports (phase 2)

Status: draft for approval, 2026-12-16.

## Goal

Your cofounder wants to "see Breezz's expenses". This adds a **Spend** tab under Expenses that answers three questions:

1. How much did we spend each month?
2. On what (by category)?
3. With whom (by vendor)?

## Decisions already made

- **Currency:** everything is converted to **CAD**, the base currency in settings. Each bill uses the exchange rate on its bill date. The original amount still shows next to each bill.
- **What counts as spend:** every bill except voided ones, **paid and unpaid**, grouped by **bill date**.
- **Placement:** a new **Spend** tab: Reconcile · Inbox · Bills · **Spend** · Vendors · Bank · Export. It is for the accounts and admin roles only, the same as the rest of Expenses.

## What the page shows

1. **Period filter:** a "From" month and a "To" month, defaulting to the last 12 months. It is a plain GET form, so the page address can be bookmarked or shared.
2. **Summary tiles:**
   - total for the period
   - this month and last month
   - number of bills
3. **By month:** a simple bar for each month, in CAD, with the amount printed on each bar.
4. **By category:** horizontal bars plus a table showing amount, share of the total and number of bills. Bills with no category show as "No category".
5. **By vendor:** the top 10 vendors as bars, with "Everyone else" grouped into one line. Each vendor name links to its bills on **Bills**, which already filters by vendor.
6. **Download CSV:** the vendor and category breakdown for the chosen period.
7. **Conversion notes, shown only when needed:**
   - "N bills used the nearest earlier exchange rate". This happens when rates weren't stored yet on the bill date.
   - "N bills couldn't be converted (no rate for XXX)". These bills are listed with their original amount and left out of the totals rather than guessed.

## How it works

- **No database change.** The page reads `bills` (with vendor and category), `currencies` and `exchange_rates` through the signed-in user's own database connection. The existing row-level security already limits these to accounts and admin.
- **Exchange-rate lookup:**
  1. Use the rate on the bill date.
  2. If there is none, use the closest earlier rate.
  3. If there is none earlier, use the closest later rate.
  4. If the currency has no rate at all, the bill is not converted and is listed separately.

  Rates are only stored from the day `FX_PROVIDER` was turned on, so older bills will mostly use step 2 or 3.
- **Pure logic in `src/domain/spend.ts`**, with unit tests: choosing the rate, converting to CAD using each currency's decimal places, and grouping by month, category and vendor.
- **The query in `src/domain/spend-queries.ts`:** it fetches the bills in the period and every stored rate into CAD for those bills' currencies. The rates table is small, so it is read in one call.
- **Charts are plain HTML/CSS bars with no new library.** Each chart has a table carrying the same numbers. The bars are decoration and hidden from screen readers; the table is what assistive technology reads. Colours come from the existing Ledger tokens. Before the chart code is written, the dataviz skill is read so the colours and contrast follow its rules.

## Files

- New:
  - `app/(app)/expenses/spend/page.tsx`
  - `app/(app)/expenses/spend/download/route.ts` (the CSV)
  - `src/domain/spend.ts` and `src/domain/spend.test.ts`
  - `src/domain/spend-queries.ts`
- Changed: `app/(app)/expenses/layout.tsx` (the Spend link).

## Checks

1. Unit tests for `spend.ts`:
   - each rate fallback case
   - a currency with no rate
   - LKR's 2 decimal places
   - month boundaries
   - voided bills left out
2. Test, type-check, lint and build, run by the tester.
3. Browser check with local test bills in CAD, LKR and USD:
   - widths 375, 768, 1024 and 1440 px
   - light and dark mode
   - keyboard only
   - no console errors
   - contrast of the bar colours measured, not judged by eye

## Not in this phase

- Charts of bank charges, or of charges marked "no bill needed".
- Budgets, forecasts and year-on-year comparisons.
- Emailing the report.

## Estimate

About half a day.
