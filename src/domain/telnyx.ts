import { z } from "zod";
import { MAX_BILL_FILE_BYTES } from "./expenses";

// Telnyx invoices, imported into the bills inbox automatically. The rules here are pure; the real
// Telnyx, Storage and database calls are passed in (see src/expenses/telnyx.ts), so the import
// flow is tested with fakes. Amounts are not in the API: the reader reads them from the PDF.

/** Most invoices imported in one cron run. */
export const TELNYX_IMPORT_LIMIT = 2;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const telnyxInvoiceSchema = z.object({
  invoice_id: z.uuid(),
  period_start: isoDate,
  period_end: isoDate,
  paid: z.boolean().nullish(), // not used; tolerated so one odd value cannot stop the import
});
export type TelnyxInvoice = z.infer<typeof telnyxInvoiceSchema>;

const telnyxListSchema = z.object({ data: z.array(telnyxInvoiceSchema) });
const telnyxLinkSchema = z.object({ data: z.object({ download_url: z.url() }) });

/** The invoices in a list response (GET /v2/invoices). Throws if Telnyx sent something unexpected. */
export function parseTelnyxList(json: unknown): TelnyxInvoice[] {
  const parsed = telnyxListSchema.safeParse(json);
  if (!parsed.success) throw new Error("Telnyx sent an invoice list in an unexpected format");
  return parsed.data.data;
}

/** The PDF download link in a get-link response (GET /v2/invoices/{id}?action=link). */
export function parseTelnyxLink(json: unknown): string {
  const parsed = telnyxLinkSchema.safeParse(json);
  if (!parsed.success) throw new Error("Telnyx sent an invoice link in an unexpected format");
  return parsed.data.data.download_url;
}

/** Dedupe key stored in bill_inbox.email_message_id, so an invoice is imported once. */
export function telnyxDedupeKey(invoiceId: string): string {
  return `telnyx:${invoiceId}`;
}

/** "Jan 2027" from a period start (YYYY-MM-DD). */
export function telnyxMonthLabel(periodStart: string): string {
  const [year, month] = periodStart.split("-");
  return `${MONTHS[Number(month) - 1]} ${year}`;
}

export function telnyxSubject(periodStart: string): string {
  return `Telnyx invoice ${telnyxMonthLabel(periodStart)}`;
}

export function telnyxFileName(periodStart: string): string {
  return `telnyx-${periodStart}.pdf`;
}

/** The first day of the month before `today` (UTC), as YYYY-MM-DD. */
export function defaultImportFrom(today: Date): string {
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
}

/**
 * The TELNYX_IMPORT_FROM setting: blank means the default. Anything else must be a real
 * YYYY-MM-DD date, otherwise the job fails with a message that says what to fix.
 */
export function telnyxImportFrom(value: string | undefined, today: Date): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return defaultImportFrom(today);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? new Date(`${trimmed}T00:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== trimmed) {
    throw new Error(`TELNYX_IMPORT_FROM must be a date like 2027-01-01, not "${trimmed}"`);
  }
  return trimmed;
}

/**
 * Invoices to import now: period end on or after importFrom, not imported yet, oldest first,
 * at most `limit`. Oldest first, so a backlog is filled in order.
 */
export function invoicesToImport(input: {
  invoices: TelnyxInvoice[];
  alreadyImported: Set<string>;
  importFrom: string;
  limit: number;
}): TelnyxInvoice[] {
  return input.invoices
    .filter((i) => i.period_end >= input.importFrom && !input.alreadyImported.has(telnyxDedupeKey(i.invoice_id)))
    .sort((a, b) => a.period_start.localeCompare(b.period_start) || a.invoice_id.localeCompare(b.invoice_id))
    .slice(0, input.limit);
}

/** Why downloaded bytes cannot be stored as a bill file, or null when they can (a PDF of at most 10 MB). */
export function telnyxPdfProblem(bytes: Uint8Array): string | null {
  if (bytes.length > MAX_BILL_FILE_BYTES) return "the PDF is larger than 10 MB";
  const head = new TextDecoder().decode(bytes.subarray(0, 5));
  if (head !== "%PDF-") return "the download is not a PDF";
  return null;
}

/** The inbox row written for an imported invoice. */
export type TelnyxInboxRow = {
  source: "api";
  email_from: string;
  email_subject: string;
  email_message_id: string;
  storage_path: string;
  file_name: string;
  mime_type: "application/pdf";
  size_bytes: number;
  created_by: null;
};

export const TELNYX_SENDER = "Telnyx API";

/** Every outside call the import needs. The real ones are in src/expenses/telnyx.ts. */
export type TelnyxImportDeps = {
  /** The first page of recent invoices, newest period first. */
  listRecent(): Promise<TelnyxInvoice[]>;
  /** The dedupe keys (of those given) that already have an inbox row. */
  importedKeys(keys: string[]): Promise<Set<string>>;
  /** A short-lived download link for one invoice's PDF. */
  downloadUrl(invoiceId: string): Promise<string>;
  /** The PDF bytes at that link. Called straight after downloadUrl. */
  download(url: string): Promise<Uint8Array>;
  newFilePath(fileName: string): string;
  storeFile(path: string, bytes: Uint8Array, mimeType: string): Promise<void>;
  removeFile(path: string): Promise<void>;
  /** Null when the row already exists (another run imported the same invoice first). */
  insertRow(row: TelnyxInboxRow): Promise<{ id: string } | null>;
  /** Reads the new item with Gemini. Errors are left for the cron job to retry. */
  readItem(id: string): Promise<void>;
};

export type TelnyxImportResult = {
  /** Month labels of invoices imported this run, e.g. "Jan 2027". */
  imported: string[];
  /** Invoices another run imported while this one was working. */
  skipped: number;
  /** One entry per failed invoice: "<month>: <reason>". */
  failed: string[];
};

/**
 * Imports the next invoices. One invoice failing does not stop the others. A file stored for a row
 * that could not be written is removed again. A failure to list invoices throws.
 */
export async function importTelnyxInvoices(
  deps: TelnyxImportDeps,
  input: { importFrom: string; limit?: number },
): Promise<TelnyxImportResult> {
  const recent = await deps.listRecent();
  const imported = await deps.importedKeys(recent.map((i) => telnyxDedupeKey(i.invoice_id)));
  const todo = invoicesToImport({
    invoices: recent,
    alreadyImported: imported,
    importFrom: input.importFrom,
    limit: input.limit ?? TELNYX_IMPORT_LIMIT,
  });

  const result: TelnyxImportResult = { imported: [], skipped: 0, failed: [] };
  for (const invoice of todo) {
    const label = telnyxMonthLabel(invoice.period_start);
    try {
      if (await importOne(deps, invoice)) result.imported.push(label);
      else result.skipped++;
    } catch (err) {
      result.failed.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

/** True when the invoice was imported; false when another run got there first. */
async function importOne(deps: TelnyxImportDeps, invoice: TelnyxInvoice): Promise<boolean> {
  const fileName = telnyxFileName(invoice.period_start);
  const bytes = await deps.download(await deps.downloadUrl(invoice.invoice_id));
  const problem = telnyxPdfProblem(bytes);
  if (problem) throw new Error(problem);

  const path = deps.newFilePath(fileName);
  await deps.storeFile(path, bytes, "application/pdf");

  let row: { id: string } | null;
  try {
    row = await deps.insertRow({
      source: "api",
      email_from: TELNYX_SENDER,
      email_subject: telnyxSubject(invoice.period_start),
      email_message_id: telnyxDedupeKey(invoice.invoice_id),
      storage_path: path,
      file_name: fileName,
      mime_type: "application/pdf",
      size_bytes: bytes.length,
      created_by: null,
    });
  } catch (err) {
    await deps.removeFile(path).catch(() => undefined);
    throw err;
  }
  if (!row) {
    await deps.removeFile(path).catch(() => undefined);
    return false;
  }

  // A failed read is kept as "reading" and the cron job tries again.
  await deps.readItem(row.id).catch(() => undefined);
  return true;
}

/** The one-line detail the job reports, e.g. "imported 1 (Jan 2027); failed 1: Feb 2027: ...". */
export function telnyxImportDetail(result: TelnyxImportResult): string {
  const parts: string[] = [];
  if (result.imported.length > 0) parts.push(`imported ${result.imported.length} (${result.imported.join(", ")})`);
  if (result.skipped > 0) parts.push(`${result.skipped} already imported by another run`);
  if (result.failed.length > 0) parts.push(`failed ${result.failed.length}: ${result.failed.join("; ")}`);
  return parts.join("; ") || "nothing new";
}

/**
 * The whole job: skipped without a key; otherwise the import with the deps built from the key.
 * The factory is called only when there is a key.
 */
export async function runTelnyxImport(input: {
  apiKey: string | undefined;
  importFromEnv: string | undefined;
  today: Date;
  deps: (apiKey: string) => TelnyxImportDeps;
}): Promise<string> {
  if (!input.apiKey) return "skipped: TELNYX_API_KEY not set";
  const importFrom = telnyxImportFrom(input.importFromEnv, input.today);
  const result = await importTelnyxInvoices(input.deps(input.apiKey), { importFrom });
  return telnyxImportDetail(result);
}
