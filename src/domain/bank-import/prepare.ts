// Everything the database needs for each row before it is inserted: the dedupe key and the payout flag.

import { dedupeKeys } from "./dedupe";
import { EMPLOYEE_PAYOUT_REASON, findPayoutPayment, type TransferRef } from "./payout";
import type { NormalisedRow } from "./types";

export type PreparedRow = NormalisedRow & {
  dedupeKey: string;
  noBillReason: string | null;
  paymentId: string | null;
};

export function prepareRows(rows: readonly NormalisedRow[], transfers: readonly TransferRef[]): PreparedRow[] {
  const keys = dedupeKeys(rows);
  return rows.map((row, i) => {
    const paymentId = findPayoutPayment(row, transfers);
    return {
      ...row,
      dedupeKey: keys[i],
      paymentId,
      noBillReason: paymentId ? EMPLOYEE_PAYOUT_REASON : null,
    };
  });
}
