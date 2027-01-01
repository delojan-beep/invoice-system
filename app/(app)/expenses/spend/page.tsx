import Link from "next/link";
import { requireAccess } from "@/src/auth/dal";
import { formatDate, formatMonth } from "@/src/domain/format";
import { formatMoney, type CurrencyInfo } from "@/src/domain/money";
import { loadSpend } from "@/src/domain/spend-queries";
import { parsePeriod, type SpendRow } from "@/src/domain/spend";
import { Card } from "@/src/ui/controls";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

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

export default async function SpendPage({ searchParams }: PageProps<"/expenses/spend">) {
  await requireAccess(["accounts", "admin"]);
  const sp = await searchParams;
  const period = parsePeriod(
    typeof sp.from === "string" ? sp.from : undefined,
    typeof sp.to === "string" ? sp.to : undefined,
    new Date(),
  );
  const { summary, base, currencies } = await loadSpend(period);
  const billTotal = summary.itemCount + summary.unconverted.length;
  const money = (minor: number) => formatMoney(minor, base);
  const currencyFor = (code: string): CurrencyInfo | undefined => currencies.find((c) => c.code === code);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title font-medium text-ink-900">Spend</h1>

      <form method="get" aria-label="Choose months" className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
          From
          <input type="month" name="from" defaultValue={period.from} className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
          To
          <input type="month" name="to" defaultValue={period.to} className={INPUT} />
        </label>
        <button type="submit" className={BUTTON_SECONDARY}>
          Show
        </button>
        <a href={`/expenses/spend/download?from=${period.from}&to=${period.to}`} className={TEXT_LINK}>
          Download CSV
        </a>
      </form>

      {billTotal === 0 ? (
        <Card title="No spend">
          <p className="text-base text-ink-700">
            No spend is dated between {formatMonth(period.from)} and {formatMonth(period.to)}. Check the{" "}
            <Link href="/expenses/inbox" className={TEXT_LINK}>
              Inbox
            </Link>{" "}
            for new bills, or look through{" "}
            <Link href="/expenses/bills" className={TEXT_LINK}>
              Bills
            </Link>
            .
          </p>
        </Card>
      ) : (
        <>
          <p className="text-base text-ink-700">
            {formatMonth(period.from)} to {formatMonth(period.to)}, in {base.code}
          </p>
          <p className="text-base text-ink-700">
            Supplier bills, bank fees and other charges without a bill. Employee invoices are not included.
          </p>

          <div className="grid gap-4 sm:grid-cols-3">
            <Tile label="Total" value={money(summary.totalMinor)} />
            <Tile label="Average per month" value={money(summary.averageMinor)} />
            <Tile label="Items" value={String(summary.itemCount)} />
          </div>

          <MonthChart months={summary.months} money={money} />

          <BreakdownCard title="By category" caption="Spend by category" rows={summary.categories} money={money} />
          {summary.projects.some((p) => p.kind === "project") && (
            <BreakdownCard
              title="By project"
              caption="Spend by project"
              rows={summary.projects}
              money={money}
              rowHref={(row) => {
                if (row.kind === "project") return `/expenses/bills?project=${row.id}`;
                if (row.kind === "no_project") return "/expenses/bills?project=none";
                return null; // Charges have no bill to link to.
              }}
            />
          )}
          <BreakdownCard
            title="By vendor"
            caption="Spend by vendor"
            rows={summary.vendors}
            money={money}
            rowHref={(row) => (row.id !== null ? `/expenses/bills?vendor=${row.id}` : null)}
          />

          {summary.approximateCount > 0 && (
            <p className="text-base text-ink-700">
              {summary.approximateCount === 1 ? "1 item" : `${summary.approximateCount} items`} used the nearest available exchange
              rate because no rate was stored for their date.
            </p>
          )}

          {summary.unconverted.length > 0 && (
            <Card title="Not in the totals">
              <div className="flex flex-col gap-4">
                <p className="text-base text-ink-700">
                  These items are not counted above because no exchange rate to {base.code} is stored for their currency. Their
                  original amounts are shown.
                </p>
                <p className="text-base text-ink-700">
                  Currencies without a stored rate: {[...new Set(summary.unconverted.map((u) => u.currencyCode))].join(", ")}.
                </p>
                <ul className="flex flex-col divide-y divide-ink-100">
                  {summary.unconverted.map((u) => {
                    const currency = currencyFor(u.currencyCode);
                    const amount = currency ? formatMoney(u.amountMinor, currency) : `${u.amountMinor} ${u.currencyCode}`;
                    if (u.kind === "bill") {
                      return (
                        <li key={`bill-${u.id}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                          <Link href={`/expenses/bills/${u.id}`} className={`${TEXT_LINK} min-w-0 [overflow-wrap:anywhere]`}>
                            {u.vendorName}
                          </Link>
                          <p className="text-base text-ink-800 tabular-nums">
                            {formatDate(`${u.billDate}T00:00:00Z`, "UTC")} · {amount}
                          </p>
                        </li>
                      );
                    }
                    // A bank charge has no page of its own, so it links to Reconcile.
                    return (
                      <li key={`charge-${u.id}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                        <Link href="/expenses" className={`${TEXT_LINK} min-w-0 max-w-full [overflow-wrap:anywhere] text-left`}>
                          {u.description}
                        </Link>
                        <p className="text-base text-ink-800 tabular-nums">
                          {formatDate(`${u.bookedOn}T00:00:00Z`, "UTC")} · {amount}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </Card>
          )}
        </>
      )}

      {summary.unexplained.count > 0 && (
        <Card title="Not explained yet">
          <div className="flex flex-col gap-4">
            <p className="text-base text-ink-700">
              {summary.unexplained.count === 1 ? "1 bank charge has" : `${summary.unexplained.count} bank charges have`} no bill and no
              reason yet, together {money(summary.unexplained.totalMinor)}.
            </p>
            <p className="text-base text-ink-700">
              They are not in the totals above, because some may belong to a bill that is already counted.
            </p>
            {summary.unexplained.unconvertedCount > 0 && (
              <p className="text-base text-ink-700">
                {summary.unexplained.unconvertedCount === 1
                  ? "1 of them has no exchange rate, so it is not in that figure."
                  : `${summary.unexplained.unconvertedCount} of them have no exchange rate, so they are not in that figure.`}
              </p>
            )}
            <p className="text-base text-ink-700">
              <Link href="/expenses" className={TEXT_LINK}>
                Go to Reconcile
              </Link>{" "}
              to match each one to a bill, or to say why it has no bill.
            </p>
          </div>
        </Card>
      )}
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-ink-200 bg-surface p-4 sm:p-6">
      <p className="text-sm font-medium uppercase tracking-[0.08em] text-ink-600">{label}</p>
      <p className="mt-2 text-amount font-medium tabular-nums text-brand-900">{value}</p>
    </div>
  );
}

type Month = { month: string; totalMinor: number; itemCount: number };

function MonthChart({ months, money }: { months: Month[]; money: (minor: number) => string }) {
  const max = Math.max(0, ...months.map((m) => m.totalMinor));
  const last = months.length - 1;
  const highest = months.findIndex((m) => m.totalMinor === max);
  // Labels thin out when there are many months: every other month on phones, every third beyond a year.
  const stepSmall = months.length > 12 ? 3 : 2;
  const stepLarge = months.length > 12 ? 3 : 1;
  const label = (m: Month) => `${shortMonth(m.month).name} ${shortMonth(m.month).year}, ${money(m.totalMinor)}`;

  return (
    <Card title="By month">
      <div className="flex flex-col gap-4">
        {/* The two values worth reading at a glance sit above the chart, so they never overlap a bar. */}
        <p className="text-base text-ink-700">
          Highest: <span className="font-medium tabular-nums text-ink-900">{label(months[highest])}</span>
          {highest !== last && (
            <>
              {" · "}Latest: <span className="font-medium tabular-nums text-ink-900">{label(months[last])}</span>
            </>
          )}
        </p>
        <div aria-hidden="true">
          <div className="flex h-56 items-end gap-0.5 border-b border-ink-300 sm:gap-1">
            {months.map((m) => {
              const height = max > 0 ? (m.totalMinor / max) * 100 : 0;
              const tip = `${shortMonth(m.month).name} ${shortMonth(m.month).year} · ${money(m.totalMinor)} · ${m.itemCount} ${m.itemCount === 1 ? "item" : "items"}`;
              return (
                <div key={m.month} title={tip} className="flex h-full min-w-0 flex-1 items-end">
                  <div className="w-full rounded-t bg-brand-600" style={{ height: `${height}%` }} />
                </div>
              );
            })}
          </div>
          <div className="flex gap-0.5 pt-2 sm:gap-1">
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

        <details className="text-base text-ink-700">
          <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-sm font-medium text-brand-700 hover:underline">
            Show as table
          </summary>
          <table className="mt-3 w-full table-auto text-left">
            <caption className="sr-only">Spend by month</caption>
            <thead>
              <tr className="border-b border-ink-200 text-sm font-medium uppercase tracking-[0.08em] text-ink-600">
                <th scope="col" className="py-2 pr-3 font-medium">Month</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Amount</th>
                <th scope="col" className="py-2 text-right font-medium">Items</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month} className="border-b border-ink-100 last:border-0">
                  <th scope="row" className="py-2 pr-3 font-normal text-ink-900">
                    {shortMonth(m.month).name} {shortMonth(m.month).year}
                  </th>
                  <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums text-ink-900">{money(m.totalMinor)}</td>
                  <td className="py-2 text-right tabular-nums text-ink-700">{m.itemCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
    </Card>
  );
}

function BreakdownCard<T extends SpendRow>({
  title,
  caption,
  rows,
  money,
  rowHref,
}: {
  title: string;
  caption: string;
  rows: T[];
  money: (minor: number) => string;
  /** Where a row's name links to, or null for no link. */
  rowHref?: (row: T) => string | null;
}) {
  const largest = Math.max(0, ...rows.map((r) => r.totalMinor));
  return (
    <Card title={title}>
      <table className="w-full table-auto text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-ink-200 text-sm font-medium uppercase tracking-[0.08em] text-ink-600">
            <th scope="col" className="py-2 pr-3 font-medium">Name</th>
            <th scope="col" className="hidden py-2 pr-3 sm:table-cell">
              <span className="sr-only">Bar, relative to the largest</span>
            </th>
            <th scope="col" className="py-2 pr-3 text-right font-medium">Amount</th>
            <th scope="col" className="hidden py-2 pr-3 text-right font-medium sm:table-cell">Share</th>
            <th scope="col" className="py-2 text-right font-medium">Items</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const width = largest > 0 ? (row.totalMinor / largest) * 100 : 0;
            const href = rowHref?.(row) ?? null;
            const name = href ? (
              <Link href={href} className={TEXT_LINK}>
                {row.name}
              </Link>
            ) : (
              row.name
            );
            return (
              <tr key={`${row.id ?? "none"}-${row.name}`} className="border-b border-ink-100 last:border-0">
                <th scope="row" className="min-w-0 [overflow-wrap:anywhere] py-2 pr-3 text-left font-normal text-ink-900">
                  {name}
                </th>
                <td aria-hidden="true" className="hidden py-2 pr-3 sm:table-cell sm:w-2/5">
                  <div className="h-3 w-full rounded-r bg-ink-100">
                    <div className="h-3 rounded-r bg-brand-600" style={{ width: `${width}%` }} />
                  </div>
                </td>
                <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums text-ink-900">{money(row.totalMinor)}</td>
                <td className="hidden whitespace-nowrap py-2 pr-3 text-right tabular-nums text-ink-700 sm:table-cell">{percent(row.share)}</td>
                <td className="whitespace-nowrap py-2 text-right tabular-nums text-ink-700">{row.itemCount}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
