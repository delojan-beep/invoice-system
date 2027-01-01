import Link from "next/link";
import { requireAccess } from "@/src/auth/dal";
import { loadCashFlow, loadLatestBankRows } from "@/src/domain/cash-flow-queries";
import type { CashFlowLine, CashFlowMoneyIn, CashFlowUnconverted } from "@/src/domain/cash-flow";
import { formatDate, formatMonth } from "@/src/domain/format";
import { formatMoney, type CurrencyInfo } from "@/src/domain/money";
import { parsePeriod } from "@/src/domain/spend";
import { Card } from "@/src/ui/controls";
import { TransferButton } from "./transfer-button";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

/** The money in list shows this many rows. The rest are said to exist, and the period narrows them. */
const MONEY_IN_LIMIT = 100;

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const INPUT = "min-h-11 rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900";
const BUTTON_SECONDARY = "inline-flex min-h-11 items-center justify-center rounded-lg border border-ink-400 bg-surface px-4 py-2 text-base font-medium text-ink-800 hover:bg-ink-50";
const TEXT_LINK = "inline-flex min-h-11 items-center rounded-sm text-base font-medium text-brand-700 hover:underline";

function shortMonth(month: string) {
  const [year, m] = month.split("-").map(Number);
  return { name: SHORT_MONTHS[m - 1], year: String(year) };
}

function percent(share: number) {
  return `${(share * 100).toFixed(1)}%`;
}

export default async function CashFlowPage({ searchParams }: PageProps<"/expenses/cash-flow">) {
  await requireAccess(["accounts", "admin"]);
  const sp = await searchParams;
  const period = parsePeriod(
    typeof sp.from === "string" ? sp.from : undefined,
    typeof sp.to === "string" ? sp.to : undefined,
    new Date(),
  );
  const accountParam = typeof sp.account === "string" ? sp.account : null;
  const { summary, base, currencies, accounts, accountId, rowCount } = await loadCashFlow(period, accountParam);

  const money = (minor: number) => formatMoney(minor, base);
  const currencyFor = (code: string): CurrencyInfo | undefined => currencies.find((c) => c.code === code);
  const today = new Date().toISOString().slice(0, 10);
  // A statement that ends before this date may be missing its later days.
  const coverageEnd = period.endDate > today ? today : period.endDate;
  const latest = accounts.length > 0 ? await loadLatestBankRows(accounts.map((a) => a.id)) : new Map<string, string | null>();
  const downloadHref = `/expenses/cash-flow/download?from=${period.from}&to=${period.to}${accountId ? `&account=${accountId}` : ""}`;
  const { totals } = summary;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title font-medium text-ink-900">Cash flow</h1>

      <p className="text-base text-ink-700">From your imported bank statements, in {base.code}.</p>

      <form method="get" aria-label="Choose months and bank account" className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
          From
          <input type="month" name="from" defaultValue={period.from} className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
          To
          <input type="month" name="to" defaultValue={period.to} className={INPUT} />
        </label>
        <label className="flex max-w-full flex-col gap-1 text-base font-medium text-ink-700">
          Bank account
          <select name="account" defaultValue={accountId ?? ""} className={`${INPUT} max-w-full`}>
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.currency_code}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={BUTTON_SECONDARY}>
          Show
        </button>
        <a href={downloadHref} className={TEXT_LINK}>
          Download CSV
        </a>
      </form>

      {accounts.length === 0 ? (
        <Card title="No bank account yet">
          <p className="text-base text-ink-700">
            Cash flow is built from imported bank statements, so it needs a bank account first. Add one on{" "}
            <Link href="/expenses/bank" className={TEXT_LINK}>
              Bank
            </Link>
            .
          </p>
        </Card>
      ) : rowCount === 0 ? (
        <Card title="No bank rows in this period">
          <p className="text-base text-ink-700">
            No bank rows are dated between {formatMonth(period.from)} and {formatMonth(period.to)}
            {accountId ? " for this account" : ""}.{" "}
            <Link href="/expenses/bank/import" className={TEXT_LINK}>
              Import a statement
            </Link>{" "}
            to add them.
          </p>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            <Tile label="Money in" value={money(totals.inMinor)} />
            <Tile label="Money out" value={money(totals.outMinor)} />
            <Tile label="Difference" value={money(totals.differenceMinor)} />
          </div>

          <MonthChart months={summary.months} money={money} />

          <BreakdownCard
            title="Where the money went"
            caption="Money out by where it went"
            lines={summary.outLines}
            money={money}
            linkFor={(key) => (key === "not_explained" ? "/expenses" : null)}
          />
          {summary.outLines.some((l) => l.key === "not_explained" && l.totalMinor > 0) && (
            <p className="text-base text-ink-700">
              Not explained yet is money out with no bill and no reason. Match each charge on{" "}
              <Link href="/expenses" className={TEXT_LINK}>
                Reconcile
              </Link>{" "}
              to clear it.
            </p>
          )}

          <Card title="Money in">
            <div className="flex flex-col gap-6">
              <BreakdownTable caption="Money in by where it came from" lines={summary.inLines} money={money} />

              <div className="flex flex-col gap-3 border-t border-ink-200 pt-5">
                <p className="text-base text-ink-700">
                  Moved money between your own accounts, or paid off a company card? Mark both sides as a transfer, or the same money is
                  counted twice. Mark money in here, and money out on{" "}
                  <Link href="/expenses" className={TEXT_LINK}>
                    Reconcile
                  </Link>
                  . Only mark a card payment as a transfer if you import that card&apos;s statement too. Otherwise what was bought with the
                  card is missing from these totals.
                </p>
                <MoneyInList rows={summary.moneyIn} currencyFor={currencyFor} base={base} />
              </div>
            </div>
          </Card>

          {summary.approximateCount > 0 && (
            <p className="text-base text-ink-700">
              {summary.approximateCount === 1 ? "1 row used" : `${summary.approximateCount} rows used`} the nearest available exchange
              rate because no rate was stored for their date.
            </p>
          )}

          {summary.unconverted.length > 0 && (
            <Card title="Not in the totals">
              <div className="flex flex-col gap-4">
                <p className="text-base text-ink-700">
                  These rows are not counted above because no exchange rate to {base.code} is stored for their currency. Their original
                  amounts are shown.
                </p>
                <p className="text-base text-ink-700">
                  Currencies without a stored rate: {[...new Set(summary.unconverted.map((u) => u.currencyCode))].join(", ")}.
                </p>
                <ul className="flex flex-col divide-y divide-ink-100">
                  {summary.unconverted.map((u) => (
                    <UnconvertedRow key={u.id} row={u} currency={currencyFor(u.currencyCode)} />
                  ))}
                </ul>
              </div>
            </Card>
          )}
        </>
      )}

      {accounts.length > 0 && (
        <Card title="Statements">
          <ul className="flex flex-col divide-y divide-ink-100">
            {accounts.map((a) => {
              const last = latest.get(a.id) ?? null;
              return (
                <li key={a.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                  <p className="text-base font-medium text-ink-900">
                    {a.name} <span className="font-normal text-ink-600">· {a.currency_code}</span>
                  </p>
                  {last === null ? (
                    <p className="text-base text-ink-700">No statement yet</p>
                  ) : (
                    <>
                      <p className="text-base text-ink-700">Latest bank row: {formatDate(`${last}T00:00:00Z`, "UTC")}</p>
                      {last < coverageEnd && <p className="text-base text-ink-700">Later days may be missing.</p>}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-ink-200 bg-surface p-4">
      <p className="text-sm font-medium uppercase tracking-[0.08em] text-ink-600">{label}</p>
      <p className="mt-2 text-title font-medium tabular-nums whitespace-nowrap text-brand-900">{value}</p>
    </div>
  );
}

type Month = { month: string; inMinor: number; outMinor: number; differenceMinor: number; rowCount: number };

function MonthChart({ months, money }: { months: Month[]; money: (minor: number) => string }) {
  const max = Math.max(0, ...months.flatMap((m) => [m.inMinor, m.outMinor]));
  // Labels thin out when there are many months: every other month on phones, every third beyond a year.
  const stepSmall = months.length > 12 ? 3 : 2;
  const stepLarge = months.length > 12 ? 3 : 1;
  const height = (minor: number) => (max > 0 ? (minor / max) * 100 : 0);

  return (
    <Card title="By month">
      <div className="flex flex-col gap-4">
        <p className="flex flex-wrap gap-x-5 gap-y-2 text-base text-ink-700">
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="size-3 rounded-sm bg-brand-600" />
            Money in
          </span>
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="size-3 rounded-sm bg-ink-400" />
            Money out
          </span>
        </p>
        <div aria-hidden="true">
          <div className="flex h-56 items-end gap-px border-b border-ink-300 sm:gap-1">
            {months.map((m) => (
              <div key={m.month} className="flex h-full min-w-0 flex-1 items-end gap-px">
                <div className="w-1/2 rounded-t bg-brand-600" style={{ height: `${height(m.inMinor)}%` }} />
                <div className="w-1/2 rounded-t bg-ink-400" style={{ height: `${height(m.outMinor)}%` }} />
              </div>
            ))}
          </div>
          <div className="flex gap-px pt-2 sm:gap-1">
            {months.map((m, i) => {
              const name = shortMonth(m.month);
              const yearLine = i === 0 || m.month.endsWith("-01");
              const xs = i % stepSmall === 0 ? "block" : "hidden";
              const sm = i % stepLarge === 0 ? "sm:block" : "sm:hidden";
              return (
                <div key={m.month} className="min-w-0 flex-1 text-center text-sm text-ink-600">
                  <span className={`${xs} ${sm} whitespace-nowrap`}>
                    {name.name}
                    {yearLine && <span className="block">{name.year}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Stacked on phones: each figure sits under its label. Side by side from the small breakpoint up.
            The roles are stated because the stacked layout (display: block) would otherwise drop them. */}
        <table role="table" className="w-full table-auto text-left text-base">
          <caption className="sr-only">Cash flow by month</caption>
          <thead className="hidden sm:table-header-group">
            <tr className="border-b border-ink-200 text-sm font-medium uppercase tracking-[0.08em] text-ink-600">
              <th scope="col" className="py-2 pr-3 font-medium">Month</th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">Money in</th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">Money out</th>
              <th scope="col" className="py-2 text-right font-medium">Difference</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month} role="row" className="block border-b border-ink-100 py-2 last:border-0 sm:table-row sm:py-0">
                <th scope="row" role="rowheader" className="block pt-1 text-left font-medium text-ink-900 sm:table-cell sm:py-2 sm:pr-3 sm:font-normal">
                  {shortMonth(m.month).name} {shortMonth(m.month).year}
                </th>
                <td role="cell" className="flex justify-between gap-3 py-1 tabular-nums text-ink-900 sm:table-cell sm:whitespace-nowrap sm:py-2 sm:pr-3 sm:text-right">
                  <span className="text-ink-700 sm:hidden">Money in</span>
                  <span>{money(m.inMinor)}</span>
                </td>
                <td role="cell" className="flex justify-between gap-3 py-1 tabular-nums text-ink-900 sm:table-cell sm:whitespace-nowrap sm:py-2 sm:pr-3 sm:text-right">
                  <span className="text-ink-700 sm:hidden">Money out</span>
                  <span>{money(m.outMinor)}</span>
                </td>
                <td role="cell" className="flex justify-between gap-3 pb-1 tabular-nums text-ink-900 sm:table-cell sm:whitespace-nowrap sm:py-2 sm:text-right">
                  <span className="text-ink-700 sm:hidden">Difference</span>
                  <span>{money(m.differenceMinor)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function BreakdownTable({
  caption,
  lines,
  money,
  linkFor,
}: {
  caption: string;
  lines: CashFlowLine<string>[];
  money: (minor: number) => string;
  linkFor?: (key: string) => string | null;
}) {
  return (
    <table className="w-full table-auto text-left">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="border-b border-ink-200 text-sm font-medium uppercase tracking-[0.08em] text-ink-600">
          <th scope="col" className="py-2 pr-3 font-medium">Name</th>
          <th scope="col" className="py-2 pr-3 text-right font-medium">Amount</th>
          <th scope="col" className="py-2 pr-3 text-right font-medium">Share</th>
          <th scope="col" className="py-2 text-right font-medium">Items</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => {
          const href = linkFor?.(line.key) ?? null;
          return (
            <tr key={line.key} className="border-b border-ink-100 last:border-0">
              <th scope="row" className="min-w-0 [overflow-wrap:anywhere] py-2 pr-3 text-left font-normal text-ink-900">
                {href ? (
                  <Link href={href} className={TEXT_LINK}>
                    {line.label}
                  </Link>
                ) : (
                  line.label
                )}
              </th>
              <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums text-ink-900">{money(line.totalMinor)}</td>
              <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums text-ink-700">{percent(line.share)}</td>
              <td className="py-2 text-right tabular-nums text-ink-700">{line.itemCount}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function BreakdownCard({
  title,
  caption,
  lines,
  money,
  linkFor,
}: {
  title: string;
  caption: string;
  lines: CashFlowLine<string>[];
  money: (minor: number) => string;
  linkFor?: (key: string) => string | null;
}) {
  return (
    <Card title={title}>
      <BreakdownTable caption={caption} lines={lines} money={money} linkFor={linkFor} />
    </Card>
  );
}

function MoneyInList({
  rows,
  currencyFor,
  base,
}: {
  rows: CashFlowMoneyIn[];
  currencyFor: (code: string) => CurrencyInfo | undefined;
  base: CurrencyInfo;
}) {
  if (rows.length === 0) return <p className="text-base text-ink-700">No money came in during this period.</p>;
  const shown = rows.slice(0, MONEY_IN_LIMIT);
  const more = rows.length - shown.length;

  return (
    <div className="flex flex-col gap-3">
      {more > 0 && (
        <p className="text-base text-ink-700">
          Showing the first {MONEY_IN_LIMIT} of {rows.length} incoming payments. {more} more {more === 1 ? "is" : "are"} not shown. Narrow the
          period to see them.
        </p>
      )}
      <ul className="flex flex-col divide-y divide-ink-100">
        {shown.map((r) => {
          const currency = currencyFor(r.currencyCode);
          const amount = currency ? formatMoney(r.amountMinor, currency) : `${r.amountMinor} ${r.currencyCode}`;
          return (
            <li key={r.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-sm text-ink-600">
                  {formatDate(`${r.bookedOn}T00:00:00Z`, "UTC")} · {r.bankAccountName}
                </p>
                <p className="min-w-0 [overflow-wrap:anywhere] text-base text-ink-900">{r.description}</p>
                {r.currencyCode !== base.code && <p className="text-sm text-ink-600">Original amount in {r.currencyCode}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 sm:shrink-0 sm:justify-end">
                <p className="text-base tabular-nums text-ink-900">{amount}</p>
                {/* One button in one place, so it keeps keyboard focus and its message when the row is marked. */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {r.isTransfer && <p className="text-base text-ink-700">Transfer between own accounts</p>}
                  <TransferButton transactionId={r.id} description={r.description} marked={r.isTransfer} />
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function UnconvertedRow({ row, currency }: { row: CashFlowUnconverted; currency: CurrencyInfo | undefined }) {
  const amount = currency ? formatMoney(row.amountMinor, currency) : `${row.amountMinor} ${row.currencyCode}`;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-col">
        <p className="min-w-0 [overflow-wrap:anywhere] text-base text-ink-900">{row.description}</p>
        <p className="text-sm text-ink-600">
          {formatDate(`${row.bookedOn}T00:00:00Z`, "UTC")} · {row.bankAccountName} · {row.direction === "in" ? "Money in" : "Money out"}
        </p>
      </div>
      <p className="text-base text-ink-800 tabular-nums">{amount}</p>
    </li>
  );
}
