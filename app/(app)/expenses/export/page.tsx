import { requireAccess } from "@/src/auth/dal";
import { Card } from "@/src/ui/controls";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function ExportPage() {
  await requireAccess(["accounts", "admin"]);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title font-medium text-ink-900">Export</h1>
      <Card>
        <form action="/expenses/export/download" method="get" className="flex flex-col gap-5">
          <p className="text-base text-ink-700">
            A CSV of bank charges and bills dated in this range, with their match status, the bill or charge they are matched
            to, the vendor, the category, any no-bill reason and the project (the last column).
          </p>
          <div className="flex flex-wrap gap-4">
            <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
              From
              <input type="date" name="from" required className="min-h-11 rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900" />
            </label>
            <label className="flex flex-col gap-1 text-base font-medium text-ink-700">
              To
              <input type="date" name="to" required className="min-h-11 rounded-lg border border-ink-400 bg-surface px-3 text-base text-ink-900" />
            </label>
          </div>
          <div>
            <button type="submit" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-700 px-4 py-2 text-base font-medium text-on-brand transition-colors duration-150 hover:bg-brand-800">
              Download CSV
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}
