# Total spending, projects and cash flow

Status: draft for approval, 2026-12-22.

## Goal

The app should answer three questions about company money:

1. **What do we spend in total?** Not only supplier bills, but also bank fees and other charges that have no bill.
2. **What does each project cost?**
3. **Where does the cash go?** Money in, money out and the difference, by month and bank account.

## Decisions already made

- **Employee invoices stay separate from costs for now.** They are not added to Spend or to projects. No employee, approver or invoice screen changes.
- **One project per bill.** A shared bill stays under "No project", which reads as general company cost.
- **Everything is in CAD**, using the exchange rate rules the Spend tab already has. Original amounts still show.
- **Accounts and admin only**, the same as the rest of Expenses.

**What this means for the numbers:** a project's cost is its supplier bills only. It does not include the time of the people who worked on it. The Projects and Spend pages both say so in one line, so nobody reads the figure as the full cost.

## Part 1: Total spending (Spend tab)

Adds bank charges that will never have a bill.

| Bank charge | Counted in Spend? |
|---|---|
| Matched to a bill | No. The bill is already counted |
| Marked "Bank fee" | Yes, under the "Bank fees" category |
| Marked "Other: …" | Yes, under "Other" |
| Marked "Employee payout", or recognised as one | No. Employee pay stays separate |
| Marked "Transfer between own accounts" | No. The money is still ours |
| Not matched and not marked | No. Shown apart as "Not explained yet", with a link to Reconcile |
| Partly matched to a bill | The matched part is covered by the bill. The rest is "Not explained yet" |

- Bills count by bill date, and charges count by bank date.
- "Not explained yet" is kept out of the total because the charge may belong to a bill that is already counted.
- The "Bills" count becomes "Items". In "By vendor", these charges appear as one "Charges without a bill" row.
- The CSV gets the same rows.

No database change.

## Part 2: Projects

**New Projects tab:**

- Add a project (name only), rename it, or archive it. Archived projects keep their history but are no longer offered on new bills.
- A list of projects with total cost, number of bills and latest bill, for a chosen period. It includes a "No project" row, so the rows add up to total bill spend.
- Each project links to its bills, through a new Project filter on the Bills page.

**On bills:** a "Project" choice, defaulting to "No project", when adding or editing a bill and when confirming one from the Inbox. The bill page and the bills list show the project.

**On Spend:** a "By project" table, with its own "Charges without a bill" row so that its rows add up to the Spend total. "No project" shows the same figure here and on the Projects page. The CSV gets project rows, and the accountant's Export gets a project column.

**Database change (one migration, no existing data changed):**

- A `projects` table: name (unique, ignoring upper and lower case), archived date. Row-level security for accounts and admin.
- `bills.project_id`, optional. Existing bills start with no project.
- `confirm_bill_inbox` gets an optional project. The migration drops the old signature, creates the new one with `p_project uuid default null` last, and repeats the revoke and grant lines. (`create or replace` would leave two versions and make calls without a project ambiguous.) Calls without a project still work, so the live site keeps running between the database change and the merge.
- Creating, renaming and archiving a project is recorded in the existing activity log. That log only accepts a fixed list of actions, so the migration replaces its check constraint with one that also allows `save_project` and `archive_project`. The project's id and name go in `detail`.

## Part 3: Cash flow

**New Cash flow tab**, built only from imported bank statements:

- **Filters:** from month, to month and bank account (all by default).
- **Tiles:** money in, money out, difference.
- **By month:** a table with money in, money out and difference, plus simple bars.
- **Where the money went:** paid bills, bank fees, employee payouts, other, and not explained yet. A partly matched charge is split the same way as in Part 1.
- **Money in:** the list of incoming payments, each with a button to mark it "Transfer between own accounts" and one to undo that.
- **Statement coverage:** the date of the latest bank row for each account, so a month with a missing statement isn't mistaken for a quiet month.
- **Download CSV.**

**Transfers between your own accounts:**

- With all accounts shown, both sides are left out. Otherwise moving 1,000 from one account to another would look like 1,000 earned and 1,000 spent.
- **Paying off a company card is a transfer too.** If both the card and the bank statements are uploaded, the card payment has to be marked, or the same money counts as going out twice.
- Both sides of a transfer need marking: the money out on Reconcile, and the money in on this page. The page's help text says so.
- With one account chosen, transfers show on their own line and count, because the money did enter or leave that account.

**Employee payouts appear here as one line.** They come from the bank statement, not from employee invoices. Leaving them out would make the cash figures wrong. They are still not counted as spend or as project cost.

The database already allows an incoming payment to be marked, so no change is needed there. The "Marked no bill needed" list on Reconcile will be limited to money out, so marked incoming payments don't appear in it.

**Needs your data:** the page stays empty until a bank account is added and a statement is uploaded. When last checked on 2026-12-22, the live site had neither. The empty page links to both steps.

## Navigation

Reconcile · Inbox · Bills · Spend · **Projects** · **Cash flow** · Vendors · Bank · Export

That is nine tabs. On a phone they wrap onto more rows, as they do now.

## Files

**New**

- `supabase/migrations/20261222000000_projects.sql` and `supabase/tests/database/projects.test.sql`
- `app/(app)/expenses/projects/` (page, form, actions)
- `app/(app)/expenses/cash-flow/` (page, CSV download, actions)
- `src/domain/cash-flow.ts` with tests, and `src/domain/cash-flow-queries.ts`

**Changed**

- `src/domain/spend.ts` with tests, `spend-queries.ts`, and the Spend page and CSV
- `src/domain/expense-queries.ts`, `bill-form.tsx`, the bill pages, the Inbox review page and the Export CSV
- `app/(app)/expenses/actions.ts`: only `saveBill` and `confirmInboxItem`
- `app/(app)/expenses/layout.tsx`: the two tabs
- `src/supabase/database.types.ts`: regenerated

**Another session has uncommitted work in this folder**, including other parts of `expenses/actions.ts`. Only this plan's own lines will be staged. The employee invoice files are not touched.

## Notes for the build

- Read bank rows and matches in pages, as `readAll` does in `spend-queries.ts`. Supabase returns at most 1,000 rows per query.
- On Spend, "Not in the totals" links every row to a bill. Bank charges have no bill page, so those rows link to Reconcile instead. The empty message and the exchange-rate note also need wording that covers charges.

## Order

Each part is reviewed, tested and usable before the next one starts:

1. Total spending
2. Projects
3. Cash flow

The work goes on a new branch from `main`. Committing, the live database change and the merge each wait for your OK.

## Checks

1. **Unit tests:**
   - each row of the table in Part 1, including a charge only partly matched to a bill
   - project totals plus "No project" equal total bill spend
   - "By project" rows on Spend equal the Spend total
   - transfers with all accounts and with one account, including a company card payment
   - months with no bank rows, and currencies with no exchange rate
2. **Database tests:** employees and approvers can't read or change projects; duplicate names are refused; confirming an Inbox bill works with and without a project.
3. **Test, type-check, lint and production build.**
4. **By hand:** local sample data in CAD, USD and LKR, with the totals compared to a hand calculation.
5. **In the browser:** 375, 768, 1024 and 1440 px, light and dark mode, keyboard only, contrast measured, no console errors. The 375 px check will also cover the screens from the last update, which were not checked at that width.

## Not in this plan

- Employee invoices in spending or project costs. This can be added later without redoing this work.
- Splitting one bill across projects, or putting bank charges on a project.
- Budgets, forecasts and customer invoices.
- Bank balances. Statements are imported as movements, so a balance would also need an opening amount for each account.
- Adding new expense categories on screen.
