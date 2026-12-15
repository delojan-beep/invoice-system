// Shared rules for the bills inbox. No database access here, so client components can use it too.

export type InboxStatus = "reading" | "ready" | "failed" | "confirmed" | "discarded";

export const INBOX_STATUS_LABELS: Record<InboxStatus, string> = {
  reading: "Reading…",
  ready: "Ready to check",
  failed: "Couldn't read",
  confirmed: "Done",
  discarded: "Discarded",
};

/**
 * Reading is retried by the cron job until an item has been tried this many times.
 * Six, because Gemini's free tier often answers "503 high demand" for a while; cron runs every 15 minutes.
 */
export const MAX_READ_ATTEMPTS = 6;

/** An item still reading after this long (since its last attempt started) is picked up by cron. */
export const STALE_READ_MS = 10 * 60 * 1000;

/** Where an uploaded inbox file is stored in the bill-files bucket: inbox/<unique>-<safe name>. */
export function inboxFilePath(fileName: string, unique: string) {
  const safe = fileName.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80);
  return `inbox/${unique}-${safe}`;
}

/** The only paths the server accepts for an uploaded inbox file (no folders, no traversal). */
export const INBOX_PATH_PATTERN = /^inbox\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[A-Za-z0-9._-]+$/;

/**
 * Lower-case words only, with accents and punctuation removed, so "Telnyx, Inc." and
 * "telnyx inc" compare equal.
 */
export function normaliseName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type VendorCandidate = { id: string; name: string; aliases: string[] };

/**
 * The vendor a read name refers to: a vendor name first, then an alias from the statements.
 * Null when nothing matches; the review page then offers to create the vendor.
 */
export function matchVendor<T extends VendorCandidate>(readName: string | null, vendors: T[]): T | null {
  if (!readName) return null;
  const wanted = vendorKey(readName);
  if (!wanted) return null;
  const byName = vendors.find((v) => vendorKey(v.name) === wanted);
  if (byName) return byName;
  return vendors.find((v) => v.aliases.some((a) => vendorKey(a) === wanted)) ?? null;
}

// Company-form words that bills add and vendor names usually leave out ("Telnyx Inc" is "Telnyx").
const COMPANY_SUFFIXES = new Set(["inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "plc", "gmbh", "bv", "pty", "sa", "sarl", "ag", "pvt", "private"]);

/** A vendor name for matching: normalised, with trailing company-form words removed. */
export function vendorKey(value: string): string {
  const words = normaliseName(value).split(" ").filter(Boolean);
  while (words.length > 1 && COMPANY_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

export type BillForDuplicate = {
  id: string;
  vendor_id: string;
  reference: string | null;
  amount_minor: number;
  currency_code: string;
  status: string;
};

/**
 * An existing bill that looks like the same one: same vendor, supplier reference, amount and
 * currency, and not void. Needs a reference, otherwise nothing is compared. A warning only.
 */
export function findDuplicateBill(
  candidate: { vendorId: string; reference: string | null; amountMinor: number; currencyCode: string },
  bills: BillForDuplicate[],
): BillForDuplicate | null {
  const reference = candidate.reference ? normaliseName(candidate.reference) : "";
  if (!reference) return null;
  return (
    bills.find(
      (b) =>
        b.status !== "void" &&
        b.vendor_id === candidate.vendorId &&
        b.amount_minor === candidate.amountMinor &&
        b.currency_code === candidate.currencyCode &&
        b.reference !== null &&
        normaliseName(b.reference) === reference,
    ) ?? null
  );
}
