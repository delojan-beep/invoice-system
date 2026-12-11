// Employee payouts: money-out rows that pay an employee through Wise. They are not supplier bills,
// so they are flagged on import and left off the "charges without a bill" list.

import type { NormalisedRow } from "./types";

export const EMPLOYEE_PAYOUT_REASON = "Employee payout";

/** Shorter numbers are too likely to appear by chance inside a reference, so they are never matched. */
const MIN_DIGITS = 6;

export type TransferRef = { paymentId: string; wiseTransferId: string };

const digitsOnly = (text: string | null | undefined) => (text ?? "").replace(/\D/g, "");

/** The payment whose Wise transfer ID appears in the row's external ID or reference (digits only), if any. */
export function findPayoutPayment(row: NormalisedRow, transfers: readonly TransferRef[]): string | null {
  if (row.amountMinor >= 0) return null;
  const haystacks = [digitsOnly(row.externalId), digitsOnly(row.reference)].filter((h) => h.length > 0);
  for (const transfer of transfers) {
    const id = digitsOnly(transfer.wiseTransferId);
    if (id.length < MIN_DIGITS) continue;
    if (haystacks.some((h) => h.includes(id))) return transfer.paymentId;
  }
  return null;
}
