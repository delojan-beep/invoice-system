// Shared rules for bills and reconciliation. No database access here, so client components can use it too.

export type BillStatus = "unpaid" | "paid" | "void";

export const BILL_STATUS_LABELS: Record<BillStatus, string> = {
  unpaid: "Unpaid",
  paid: "Paid",
  void: "Void",
};

export const BANK_FEE_REASON = "Bank fee";
export const TRANSFER_REASON = "Transfer between own accounts";

/** Reasons offered for a charge that needs no bill. "Other" asks for the detail. */
export const NO_BILL_REASONS = [BANK_FEE_REASON, TRANSFER_REASON, "Employee payout", "Other"] as const;
export const OTHER_REASON = "Other";

/** Stored text for a no-bill reason. "Other" keeps the typed detail after a colon. */
export function noBillReasonText(choice: string, detail: string): string | null {
  if (choice === OTHER_REASON) {
    const text = detail.trim();
    return text ? `Other: ${text}` : null;
  }
  return (NO_BILL_REASONS as readonly string[]).includes(choice) ? choice : null;
}

export const BILL_FILE_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export const MAX_BILL_FILE_BYTES = 10 * 1024 * 1024;

/** Where a bill file is stored: <bill id>/<unique name>. The bill id is the folder the storage rules check. */
export function billFilePath(billId: string, fileName: string, unique: string) {
  const safe = fileName.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80);
  return `${billId}/${unique}-${safe}`;
}

/** Charge and bill amounts for one match, in each side's own currency. */
export function matchAllocation(
  charge: { currencyCode: string; remainingMinor: number },
  bill: { currencyCode: string; remainingMinor: number },
): { chargeMinor: number; billMinor: number } {
  if (charge.currencyCode === bill.currencyCode) {
    const amount = Math.min(charge.remainingMinor, bill.remainingMinor);
    return { chargeMinor: amount, billMinor: amount };
  }
  // Different currencies: the whole remainder of each side, since the two amounts only agree within 3%.
  return { chargeMinor: charge.remainingMinor, billMinor: bill.remainingMinor };
}

/** "2026-11" -> the first and last day of that month. */
export function monthRange(month: string): { from: string; to: string } | null {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  const [year, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}
