// Turns raw CSV rows into normalised bank transactions, using the columns the user picked.
// Errors are per row, so one bad line does not stop the rest of the file.

import { type DateFormat, type ImportResult, type ImportSource, type NormalisedRow, type RawTable, type RowError } from "./types";

export type ColumnMapping = {
  date: string;
  description: string;
  /** One signed column: negative = money out. Use this or the moneyOut/moneyIn pair. */
  amount?: string;
  moneyOut?: string;
  moneyIn?: string;
  currency?: string;
  reference?: string;
  externalId?: string;
  counterparty?: string;
  dateFormat: DateFormat;
  decimalSeparator: "." | ",";
  /** Multiply every amount by -1 (for banks that show money out as positive). */
  flipSign: boolean;
};

/** Known currency codes and how many decimal places each has. */
export type CurrencyTable = Record<string, number>;

export type MappingContext = {
  defaultCurrency: string;
  currencies: CurrencyTable;
};

/** Finds a header by name, ignoring case and surrounding spaces. Returns the header as the file wrote it. */
export function findHeader(headers: readonly string[], name: string | undefined): string | undefined {
  if (!name) return undefined;
  const wanted = name.trim().toLowerCase();
  return headers.find((h) => h.trim().toLowerCase() === wanted);
}

/** Problems that stop the mapping from working at all. An empty list means it can be used. */
export function mappingProblems(headers: readonly string[], mapping: ColumnMapping, ctx: MappingContext): string[] {
  const problems: string[] = [];
  const check = (label: string, column: string | undefined, required: boolean) => {
    if (!column) {
      if (required) problems.push(`Choose the ${label} column.`);
      return;
    }
    if (!findHeader(headers, column)) problems.push(`The ${label} column "${column}" is not in this file.`);
  };

  check("date", mapping.date, true);
  check("description", mapping.description, true);
  check("currency", mapping.currency, false);
  check("reference", mapping.reference, false);
  check("external ID", mapping.externalId, false);
  check("counterparty", mapping.counterparty, false);

  const single = Boolean(mapping.amount);
  const split = Boolean(mapping.moneyOut || mapping.moneyIn);
  if (single && split) problems.push("Use either one amount column or the money-out and money-in pair, not both.");
  if (!single && !split) problems.push("Choose the amount column, or the money-out and money-in columns.");
  if (single) check("amount", mapping.amount, true);
  if (split) {
    check("money-out", mapping.moneyOut, true);
    check("money-in", mapping.moneyIn, true);
  }

  if (!ctx.currencies[ctx.defaultCurrency]) problems.push(`The account currency ${ctx.defaultCurrency} is not known.`);
  return problems;
}

const isRealDate = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** Reads a date in one of the supported formats. Any time after the date is ignored. Returns YYYY-MM-DD or null. */
export function parseBankDate(raw: string, format: DateFormat): string | null {
  const token = raw.trim().split(/[\sT]/)[0];
  let y: number;
  let m: number;
  let d: number;

  const pick = (re: RegExp) => re.exec(token);
  if (format === "YYYY-MM-DD") {
    const r = pick(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!r) return null;
    [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  } else {
    const separator = format === "DD/MM/YYYY" || format === "MM/DD/YYYY" ? "/" : format === "DD-MM-YYYY" ? "-" : "\\.";
    const r = pick(new RegExp(`^(\\d{1,2})${separator}(\\d{1,2})${separator}(\\d{4})$`));
    if (!r) return null;
    y = Number(r[3]);
    if (format === "MM/DD/YYYY") {
      m = Number(r[1]);
      d = Number(r[2]);
    } else {
      d = Number(r[1]);
      m = Number(r[2]);
    }
  }

  if (!isRealDate(y, m, d)) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Reads an amount as signed minor units with the given decimal separator. Thousand
 * separators (commas, dots, spaces, apostrophes) are removed. Accepts a leading minus,
 * a unicode minus, or brackets for negative. Returns an error text when the amount can't be read.
 */
export function parseSignedMinor(raw: string, decimalSeparator: "." | ",", places: number): { minor: number } | { error: string } {
  let text = raw.trim().replace(/[\s\u00a0\u202f']/g, "");
  if (text === "") return { error: "The amount is empty" };

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith("-") || text.startsWith("\u2212")) {
    negative = !negative;
    text = text.slice(1);
  } else if (text.startsWith("+")) {
    text = text.slice(1);
  }

  text = decimalSeparator === "," ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");

  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return { error: `"${raw.trim()}" is not an amount` };
  const [, whole, fraction = ""] = match;
  if (fraction.length > places) return { error: `"${raw.trim()}" has more decimal places than this currency uses` };

  const minor = Number(whole) * 10 ** places + Number(fraction.padEnd(places, "0") || 0);
  if (!Number.isSafeInteger(minor)) return { error: `"${raw.trim()}" is too large` };
  return { minor: negative ? -minor : minor };
}

/** Turns every data row of a table into a normalised transaction, or a per-row error. */
export function mapRows(
  table: RawTable,
  mapping: ColumnMapping,
  ctx: MappingContext,
  source: ImportSource = "csv",
): ImportResult {
  const rows: NormalisedRow[] = [];
  const errors: RowError[] = [];
  const headers = table.headers;
  const col = (name: string | undefined) => {
    const header = findHeader(headers, name);
    return header === undefined ? -1 : headers.indexOf(header);
  };

  const dateIx = col(mapping.date);
  const descIx = col(mapping.description);
  const amountIx = col(mapping.amount);
  const outIx = col(mapping.moneyOut);
  const inIx = col(mapping.moneyIn);
  const currencyIx = col(mapping.currency);
  const referenceIx = col(mapping.reference);
  const externalIx = col(mapping.externalId);
  const counterpartyIx = col(mapping.counterparty);
  const places = (code: string) => ctx.currencies[code] ?? 2;

  table.rows.forEach((cells, index) => {
    const row = index + 1;
    const cell = (ix: number) => (ix >= 0 ? (cells[ix] ?? "").trim() : "");
    const fail = (reason: string) => errors.push({ row, reason });

    if (dateIx < 0 || descIx < 0) return fail("The date or description column is not in this file");

    const bookedOn = parseBankDate(cell(dateIx), mapping.dateFormat);
    if (!bookedOn) return fail(`"${cell(dateIx)}" is not a date in the format ${mapping.dateFormat}`);

    let currencyCode = ctx.defaultCurrency;
    if (currencyIx >= 0) {
      const code = cell(currencyIx).toUpperCase();
      if (!ctx.currencies[code]) return fail(`Unknown currency "${cell(currencyIx)}"`);
      currencyCode = code;
    }

    let amount: { minor: number } | { error: string };
    if (amountIx >= 0) {
      amount = parseSignedMinor(cell(amountIx), mapping.decimalSeparator, places(currencyCode));
    } else {
      const outText = outIx >= 0 ? cell(outIx) : "";
      const inText = inIx >= 0 ? cell(inIx) : "";
      if (!outText && !inText) {
        amount = { error: "Both the money-out and money-in amounts are empty" };
      } else {
        // Money-out is shown as a positive number in the out column; the sign comes from which column it is in.
        const out = outText ? parseSignedMinor(outText, mapping.decimalSeparator, places(currencyCode)) : { minor: 0 };
        const incoming = inText ? parseSignedMinor(inText, mapping.decimalSeparator, places(currencyCode)) : { minor: 0 };
        if ("error" in out) amount = out;
        else if ("error" in incoming) amount = incoming;
        else amount = { minor: Math.abs(incoming.minor) - Math.abs(out.minor) };
      }
    }
    if ("error" in amount) return fail(amount.error);

    const signed = mapping.flipSign ? -amount.minor : amount.minor;
    if (signed === 0) return fail("The amount is zero");

    const description = cell(descIx);
    const counterparty = cell(counterpartyIx) || null;
    const reference = cell(referenceIx) || null;
    rows.push({
      source,
      rowNumber: row,
      bookedOn,
      description: description || counterparty || reference || "(no description)",
      counterparty,
      reference,
      externalId: cell(externalIx) || null,
      amountMinor: signed,
      currencyCode,
    });
  });

  return { rows, errors };
}

/** Starting point for the mapping step: picks a column for each field whose header looks right. */
export function guessMapping(headers: readonly string[]): Partial<ColumnMapping> {
  const find = (...words: string[]) =>
    headers.find((h) => words.some((w) => h.trim().toLowerCase().includes(w)));
  const guess: Partial<ColumnMapping> = {};
  const date = find("date");
  const description = find("description", "narrative", "details", "payee");
  const amount = find("amount");
  if (date) guess.date = date;
  if (description) guess.description = description;
  if (amount) guess.amount = amount;
  const currency = find("currency");
  if (currency) guess.currency = currency;
  return guess;
}

