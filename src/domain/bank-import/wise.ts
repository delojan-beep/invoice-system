// Wise Business statement preset. The headers below are provisional until a real export is checked:
// the preset only fills the mapping when the required headers are all present, and the user can change it.

import { findHeader, type ColumnMapping } from "./mapping";

export const WISE_REQUIRED_HEADERS = ["Date", "Amount", "Currency", "Description", "TransferWise ID"] as const;

/** The mapping for a Wise statement, or null when the file does not have the Wise headers. */
export function wisePreset(headers: readonly string[]): Partial<ColumnMapping> | null {
  const find = (name: string) => findHeader(headers, name);
  if (WISE_REQUIRED_HEADERS.some((name) => !find(name))) return null;

  return {
    date: find("Date"),
    description: find("Description"),
    amount: find("Amount"),
    currency: find("Currency"),
    reference: find("Payment Reference"),
    externalId: find("TransferWise ID"),
    counterparty: find("Payee Name") ?? find("Merchant"),
    dateFormat: "DD-MM-YYYY",
    decimalSeparator: ".",
    flipSign: false,
  };
}
