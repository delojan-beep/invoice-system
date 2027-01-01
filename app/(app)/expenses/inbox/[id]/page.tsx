import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAccess } from "@/src/auth/dal";
import {
  getInboxItem,
  listAllProjects,
  listBillsForDuplicateCheck,
  listCategories,
  listVendors,
} from "@/src/domain/expense-queries";
import { findDuplicateBill, INBOX_STATUS_LABELS, matchVendor } from "@/src/domain/inbox";
import { formatFileSize } from "@/src/domain/format";
import { listCurrencies } from "@/src/domain/staff-queries";
import { ActionButton } from "@/src/ui/action-button";
import { Card, Message } from "@/src/ui/controls";
import { FileName } from "@/src/ui/file-name";
import { confirmInboxItem, discardInboxItem } from "../../actions";
import { BillForm, type BillFormValues } from "../../bills/bill-form";
import { InboxRefresher } from "./inbox-refresher";

// Waits for the access check on the server before rendering (see Cache Components docs).
export const instant = false;

export default async function InboxItemPage({ params }: PageProps<"/expenses/inbox/[id]">) {
  await requireAccess(["accounts", "admin"]);
  const { id } = await params;
  const item = await getInboxItem(id);
  if (!item) notFound();

  const isReading = item.status === "reading";
  const isOpen = item.status === "ready" || item.status === "failed";
  const isImage = item.mime_type === "image/jpeg" || item.mime_type === "image/png";

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link href="/expenses/inbox" className="inline-flex min-h-11 w-fit items-center text-base font-medium text-brand-700 hover:underline">
          Back to the inbox
        </Link>
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-title font-medium text-ink-900">{item.vendor_name ?? item.file_name ?? item.email_subject ?? "Bill"}</h1>
          <p className="text-base text-ink-800">{INBOX_STATUS_LABELS[item.status]}</p>
        </div>
        {item.source === "email" && (
          <p className="text-base text-ink-600">
            From {item.email_from ?? "unknown sender"}
            {item.email_subject ? ` · Subject: ${item.email_subject}` : ""}
          </p>
        )}
        {item.source === "api" && <p className="text-base text-ink-600">From Telnyx (automatic)</p>}
      </div>

      <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
        <Card title="File">
          {item.storage_path ? (
            <div className="flex flex-col gap-3">
              {isImage ? (
                // Served through the signed-link route, which only accounts and admin can open.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/expenses/inbox/${item.id}/file`}
                  alt={`Bill file: ${item.file_name ?? "uploaded image"}`}
                  className="max-h-[70vh] w-full rounded-lg border border-ink-200 object-contain"
                />
              ) : (
                <iframe
                  src={`/expenses/inbox/${item.id}/file`}
                  title={`Bill file: ${item.file_name ?? "uploaded PDF"}`}
                  // Phone browsers don't show a PDF inside a page, so phones get only the link below.
                  className="hidden h-[70vh] w-full rounded-lg border border-ink-200 bg-surface md:block"
                />
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-600">
                {item.file_name && <FileName name={item.file_name} />}
                {item.size_bytes !== null && <span>{formatFileSize(item.size_bytes)}</span>}
                <Link href={`/expenses/inbox/${item.id}/file`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
                  Open the file in a new tab
                </Link>
              </div>
            </div>
          ) : item.email_text ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-ink-600">From the email body{item.email_from ? `, sent by ${item.email_from}` : ""}</p>
              <p className="whitespace-pre-wrap text-base text-ink-800">{item.email_text}</p>
            </div>
          ) : (
            <p className="text-base text-ink-600">There is no file for this item.</p>
          )}
        </Card>

        <div className="flex flex-col gap-6">
          {isReading && (
            <Card title="Reading the bill">
              <InboxRefresher />
              <p role="status" className="text-base text-ink-700">
                Reading the bill now. The details will appear here, usually within a minute. This page updates by itself.
              </p>
            </Card>
          )}

          {item.status === "confirmed" && item.bill_id && (
            <Card title="Done">
              <p className="text-base text-ink-700">A bill has been created from this item.</p>
              <Link href={`/expenses/bills/${item.bill_id}`} className="mt-3 inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
                Open the bill
              </Link>
            </Card>
          )}

          {item.status === "discarded" && (
            <Card title="Discarded">
              <p className="text-base text-ink-700">This item was set aside, and no bill was made from it.</p>
            </Card>
          )}

          {isOpen && <ReviewForm id={item.id} item={item} />}
        </div>
      </div>
    </div>
  );
}

async function ReviewForm({
  id,
  item,
}: {
  id: string;
  item: NonNullable<Awaited<ReturnType<typeof getInboxItem>>>;
}) {
  const [vendors, categories, projects, currencies] = await Promise.all([
    listVendors(),
    listCategories(),
    listAllProjects(),
    listCurrencies(),
  ]);
  const vendor = matchVendor(item.vendor_name, vendors);
  const currency = currencies.find((c) => c.code === item.currency_code);
  const places = currency?.decimal_places ?? 2;

  // A bill that looks like this one already (same vendor, reference and amount) is a warning, not a block.
  let duplicateLabel: string | null = null;
  if (vendor && item.reference && item.amount_minor !== null && item.currency_code) {
    const existing = await listBillsForDuplicateCheck(vendor.id, item.amount_minor, item.currency_code);
    const duplicate = findDuplicateBill(
      { vendorId: vendor.id, reference: item.reference, amountMinor: item.amount_minor, currencyCode: item.currency_code },
      existing,
    );
    if (duplicate) {
      duplicateLabel = `A ${duplicate.status} bill from this vendor with the same reference and amount already exists.`;
    }
  }

  const values: BillFormValues = {
    vendorId: vendor?.id ?? "",
    newVendor: !vendor && item.vendor_name ? item.vendor_name : "",
    billDate: item.bill_date ?? "",
    dueDate: item.due_date,
    reference: item.reference,
    amountDecimal: item.amount_minor !== null ? (item.amount_minor / 10 ** places).toFixed(places) : "",
    currencyCode: item.currency_code ?? "",
    categoryId: null,
    projectId: null,
    notes: null,
  };

  return (
    <Card
      title="Check the details"
      actions={
        <ActionButton
          action={discardInboxItem.bind(null, id)}
          label="Discard"
          variant="danger"
          confirmText="Discard this item? No bill will be made from it. The file stays in storage."
        />
      }
    >
      <div className="flex flex-col gap-4">
        {item.status === "failed" && (
          <Message error={item.error ?? "The bill couldn't be read. Fill in the details by hand."} />
        )}
        {item.status === "ready" && (
          <p className="text-sm text-ink-600">
            {vendor
              ? `Vendor on the bill matches ${vendor.name}.`
              : item.vendor_name
                ? `No vendor matches "${item.vendor_name}". Type it under "Or a new vendor" to create it.`
                : "The vendor could not be read. Choose or type one."}
          </p>
        )}
        {duplicateLabel && (
          <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-base text-amber-900">
            {duplicateLabel} Check before you create this one.
          </p>
        )}
        <BillForm
          action={confirmInboxItem.bind(null, id)}
          values={values}
          vendors={vendors.map((v) => ({ id: v.id, name: v.name }))}
          categories={categories.map((c) => ({ id: c.id, name: c.name }))}
          projects={projects.map((p) => ({ id: p.id, name: p.name, archived: p.archived_at !== null }))}
          currencies={currencies}
          submitLabel="Create bill"
        />
      </div>
    </Card>
  );
}
