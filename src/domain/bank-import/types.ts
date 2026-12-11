// Shared shapes for the bank-import pipeline. A source (CSV now, PDF later) produces
// raw rows; the mapping turns them into NormalisedRow values, which everything else uses.

export type ImportSource = "csv" | "pdf";

export const DATE_FORMATS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD-MM-YYYY", "DD.MM.YYYY"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/** A table as read from a file: the header names and the raw cell text of each record. */
export type RawTable = { headers: string[]; rows: string[][] };

/** One bank transaction in the shape the database stores. Amounts are signed minor units. */
export type NormalisedRow = {
  source: ImportSource;
  /** 1-based position among the data rows (the header is not counted). */
  rowNumber: number;
  /** YYYY-MM-DD */
  bookedOn: string;
  description: string;
  counterparty: string | null;
  reference: string | null;
  externalId: string | null;
  /** Negative = money out. */
  amountMinor: number;
  currencyCode: string;
};

export type RowError = { row: number; reason: string };

export type ImportResult = { rows: NormalisedRow[]; errors: RowError[] };
