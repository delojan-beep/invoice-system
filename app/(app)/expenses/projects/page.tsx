import Link from "next/link";
import { requireAccess } from "@/src/auth/dal";
import { listAllProjects } from "@/src/domain/expense-queries";
import { formatDate, formatMonth } from "@/src/domain/format";
import { formatMoney } from "@/src/domain/money";
import { parsePeriod } from "@/src/domain/spend";
import { loadSpend } from "@/src/domain/spend-queries";
import { ActionButton } from "@/src/ui/action-button";
import { Card } from "@/src/ui/controls";
import { saveProject, setProjectArchived } from "./actions";
import { ProjectForm } from "./project-form";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

const INPUT = "min-h-11 rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900";
const BUTTON_SECONDARY = "inline-flex min-h-11 items-center justify-center rounded-lg border border-ink-400 bg-surface px-4 py-2 text-base font-medium text-ink-800 hover:bg-ink-50";
const TEXT_LINK = "inline-flex min-h-11 items-center rounded-sm text-base font-medium text-brand-700 hover:underline";

type CostRow = {
  id: string | null;
  name: string;
  href: string;
  archived: boolean;
  totalMinor: number;
  itemCount: number;
  latestBillDate: string | null;
};

export default async function ProjectsPage({ searchParams }: PageProps<"/expenses/projects">) {
  await requireAccess(["accounts", "admin"]);
  const sp = await searchParams;
  const period = parsePeriod(
    typeof sp.from === "string" ? sp.from : undefined,
    typeof sp.to === "string" ? sp.to : undefined,
    new Date(),
  );
  const [{ summary, base }, projects] = await Promise.all([loadSpend(period), listAllProjects()]);
  const money = (minor: number) => formatMoney(minor, base);

  // Every project, with its cost in the period. A project with no bills in the period has zero.
  const rows = new Map<string, CostRow>();
  for (const p of projects) {
    rows.set(p.id, {
      id: p.id,
      name: p.name,
      href: `/expenses/bills?project=${p.id}`,
      archived: p.archived_at !== null,
      totalMinor: 0,
      itemCount: 0,
      latestBillDate: null,
    });
  }
  for (const r of summary.projects) {
    if (r.kind !== "project" || r.id === null) continue;
    const row = rows.get(r.id) ?? { id: r.id, name: r.name, href: `/expenses/bills?project=${r.id}`, archived: false, totalMinor: 0, itemCount: 0, latestBillDate: null };
    row.totalMinor = r.totalMinor;
    row.itemCount = r.itemCount;
    row.latestBillDate = r.latestBillDate;
    rows.set(r.id, row);
  }
  // Archived projects are listed only when they cost something in the period.
  const costRows = [...rows.values()]
    .filter((r) => !r.archived || r.itemCount > 0)
    .sort((a, b) => b.totalMinor - a.totalMinor || a.name.localeCompare(b.name));
  const noProject = summary.projects.find((r) => r.kind === "no_project");
  const noProjectRow = {
    total: noProject?.totalMinor ?? 0,
    count: noProject?.itemCount ?? 0,
    latestBillDate: noProject?.latestBillDate ?? null,
  };
  const billTotal = costRows.reduce((sum, r) => sum + r.totalMinor, 0) + noProjectRow.total;
  const unconvertedBills = summary.unconverted.filter((u) => u.kind === "bill").length;

  const active = projects.filter((p) => p.archived_at === null);
  const archived = projects.filter((p) => p.archived_at !== null);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title font-medium text-ink-900">Projects</h1>
      <p className="text-base text-ink-700">Supplier bills only. The time of the people who worked on a project is not included.</p>

      <Card title="Add a project">
        <ProjectForm action={saveProject.bind(null, null)} submitLabel="Add project" clearOnSuccess />
      </Card>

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
      </form>

      <Card title="Cost by project">
        <div className="flex flex-col gap-4">
          <p className="text-base text-ink-700">
            {formatMonth(period.from)} to {formatMonth(period.to)}, in {base.code}
          </p>

          {costRows.length === 0 && (
            <p className="text-base text-ink-700">No projects yet. Add one above, then choose it on a bill.</p>
          )}

          <ul className="flex flex-col divide-y divide-ink-100">
            {costRows.map((row) => (
              <CostLine key={row.id ?? row.name} row={row} money={money} />
            ))}
            <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <Link href="/expenses/bills?project=none" className={`${TEXT_LINK} min-w-0 [overflow-wrap:anywhere]`}>
                  No project
                </Link>
                <p className="text-sm text-ink-600">{billCountLabel(noProjectRow.count)} · {latestLabel(noProjectRow.latestBillDate)}</p>
              </div>
              <p className="text-base tabular-nums text-ink-900">{money(noProjectRow.total)}</p>
            </li>
          </ul>

          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-ink-200 pt-3">
            <p className="text-base font-medium text-ink-900">Total bill spend</p>
            <p className="text-base font-medium tabular-nums text-ink-900">{money(billTotal)}</p>
          </div>

          {unconvertedBills > 0 && (
            <p className="text-base text-ink-700">
              {unconvertedBills === 1 ? "1 bill is" : `${unconvertedBills} bills are`} not in these figures, because no exchange
              rate to {base.code} is stored for {unconvertedBills === 1 ? "its" : "their"} currency.{" "}
              <Link href={`/expenses/spend?from=${period.from}&to=${period.to}`} className={TEXT_LINK}>
                See Spend for the same period
              </Link>
              .
            </p>
          )}
        </div>
      </Card>

      <Card title="Manage projects">
        {active.length === 0 ? (
          <p className="text-base text-ink-600">No active projects.</p>
        ) : (
          <div className="flex flex-col gap-6">
            {active.map((p) => (
              <details key={p.id} className="group rounded-lg border border-ink-200 p-4">
                <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium text-ink-900">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                </summary>
                <div className="mt-4 flex flex-col gap-4">
                  <ProjectForm action={saveProject.bind(null, p.id)} name={p.name} submitLabel="Save name" />
                  <div>
                    <ActionButton
                      action={setProjectArchived.bind(null, p.id, true)}
                      label="Archive"
                      variant="secondary"
                      confirmText={`Archive ${p.name}? Its bills keep the project, but it will no longer be offered on new bills.`}
                    />
                  </div>
                </div>
              </details>
            ))}
          </div>
        )}
      </Card>

      {archived.length > 0 && (
        <Card title="Archived projects">
          <div className="flex flex-col gap-6">
            {archived.map((p) => (
              <details key={p.id} className="group rounded-lg border border-ink-200 p-4">
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-base font-medium text-ink-900">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                  <span className="shrink-0 text-sm font-normal text-ink-600">Archived</span>
                </summary>
                <div className="mt-4 flex flex-col gap-4">
                  <ProjectForm action={saveProject.bind(null, p.id)} name={p.name} submitLabel="Save name" />
                  <div>
                    <ActionButton action={setProjectArchived.bind(null, p.id, false)} label="Restore" variant="secondary" />
                  </div>
                </div>
              </details>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function CostLine({ row, money }: { row: CostRow; money: (minor: number) => string }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <Link href={row.href} className={`${TEXT_LINK} min-w-0 [overflow-wrap:anywhere]`}>
          {row.name}
        </Link>
        {row.archived && <span className="ml-2 text-sm font-medium text-ink-600">Archived</span>}
        <p className="text-sm text-ink-600">
          {billCountLabel(row.itemCount)} · {latestLabel(row.latestBillDate)}
        </p>
      </div>
      <p className="text-base tabular-nums text-ink-900">{money(row.totalMinor)}</p>
    </li>
  );
}

function billCountLabel(count: number) {
  return `${count} ${count === 1 ? "bill" : "bills"}`;
}

function latestLabel(date: string | null) {
  return date ? `Latest bill ${formatDate(`${date}T00:00:00Z`, "UTC")}` : "No costs in this period";
}
