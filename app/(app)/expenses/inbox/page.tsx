import Link from "next/link";
import { requireAccess } from "@/src/auth/dal";
import { listInbox } from "@/src/domain/expense-queries";
import { INBOX_STATUS_LABELS } from "@/src/domain/inbox";
import { formatDate } from "@/src/domain/format";
import { formatMoney } from "@/src/domain/money";
import { listCurrencies } from "@/src/domain/staff-queries";
import { Card } from "@/src/ui/controls";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function InboxPage() {
  await requireAccess(["accounts", "admin"]);
  const [items, currencies] = await Promise.all([listInbox(), listCurrencies()]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 className="text-title font-medium text-ink-900">Inbox</h1>
          <Link
            href="/expenses/bills/new"
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-700 px-4 py-2 text-base font-medium text-on-brand hover:bg-brand-800"
          >
            Upload a bill
          </Link>
        </div>
        <p className="text-base text-ink-600">
          Bills uploaded, emailed in, or fetched from Telnyx. Check each one, then create the bill.
        </p>
      </div>

      <Card title={`${items.length} item${items.length === 1 ? "" : "s"}`}>
        {items.length === 0 ? (
          <p className="text-base text-ink-600">
            Nothing is waiting. Upload a PDF or photo of a bill on{" "}
            <Link href="/expenses/bills/new" className="font-medium text-brand-700 underline">
              New bill
            </Link>{" "}
            and it will appear here.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-ink-100">
            {items.map((item) => {
              const currency = currencies.find((c) => c.code === item.currency_code);
              const title = item.vendor_name ?? item.file_name ?? item.email_subject ?? "Bill";
              return (
                <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <Link
                      href={`/expenses/inbox/${item.id}`}
                      className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline"
                    >
                      {title}
                    </Link>
                    <p className="text-sm text-ink-600">
                      {formatDate(item.created_at, "UTC")}
                      {item.source === "email" && item.email_from ? `From ${item.email_from}` : ""}
                      {item.source === "api" ? " · From Telnyx (automatic)" : ""}
                      {item.source === "email" && item.email_subject ? ` · ${item.email_subject}` : ""}
                      {item.file_name && item.vendor_name ? ` · ${item.file_name}` : ""}
                    </p>
                  </div>
                  <p className="text-base text-ink-800">
                    {item.amount_minor !== null && currency ? `${formatMoney(item.amount_minor, currency)} · ` : ""}
                    {INBOX_STATUS_LABELS[item.status]}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
