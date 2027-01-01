// Cash flow: what came into and went out of the bank accounts, in the base currency, by month and by
// breakdown line. Built only from imported bank rows. Pure logic, no database access, so it can be
// tested on its own. The queries live in cash-flow-queries.ts.

import { TRANSFER_REASON } from "./expenses";
import { convertMinor, type CurrencyInfo } from "./money";
import { classifyCharge, monthsInPeriod, pickRate, type ExchangeRate, type Period } from "./spend";

/** A bank row as the cash flow needs it. amountMinor is signed: positive is money in, negative is money out. */
export type CashFlowRow = {
  id: string;
  bookedOn: string;
  description: string;
  bankAccountId: string;
  bankAccountName: string;
  currencyCode: string;
  amountMinor: number;
  noBillReason: string | null;
  paymentId: string | null;
  /** Money out only: the part already matched to bills, in the row's own currency. */
  matchedMinor: number;
};

export type CashFlowInput = {
  period: Pick<Period, "from" | "to" | "startDate" | "endDate">;
  base: CurrencyInfo;
  currencies: CurrencyInfo[];
  rates: ExchangeRate[];
  /** Rows for all accounts, or only the selected one. Rows outside the period are ignored. */
  rows: CashFlowRow[];
  /** True when one bank account is selected. Transfers then count as money in or out, on their own line. */
  singleAccount: boolean;
};

export type OutLineKey = "paid_bills" | "bank_fees" | "employee_payouts" | "other" | "not_explained" | "transfers_out";
export type InLineKey = "payments_received" | "transfers_in";

export const OUT_LINE_LABELS: Record<OutLineKey, string> = {
  paid_bills: "Paid bills",
  bank_fees: "Bank fees",
  employee_payouts: "Employee payouts",
  other: "Other",
  not_explained: "Not explained yet",
  transfers_out: "Transfers to own accounts",
};

export const IN_LINE_LABELS: Record<InLineKey, string> = {
  payments_received: "Payments received",
  transfers_in: "Transfers from own accounts",
};

export type CashFlowLine<K extends string> = {
  key: K;
  label: string;
  totalMinor: number;
  /** Rows that add to this line. */
  itemCount: number;
  /** Fraction of the direction's total, 0 to 1. */
  share: number;
};

export type CashFlowUnconverted = {
  id: string;
  bookedOn: string;
  description: string;
  bankAccountName: string;
  direction: "in" | "out";
  /** Signed, in the row's own currency: positive is money in, negative is money out. */
  amountMinor: number;
  currencyCode: string;
};

export type CashFlowMoneyIn = {
  id: string;
  bookedOn: string;
  description: string;
  bankAccountName: string;
  /** Original amount in the row's own currency. */
  amountMinor: number;
  currencyCode: string;
  isTransfer: boolean;
};

export type CashFlowSummary = {
  totals: { inMinor: number; outMinor: number; differenceMinor: number };
  /** Every month of the period, empty ones included. */
  months: { month: string; inMinor: number; outMinor: number; differenceMinor: number; rowCount: number }[];
  outLines: CashFlowLine<OutLineKey>[];
  inLines: CashFlowLine<InLineKey>[];
  /** Counted rows that used a rate from another day than their date. */
  approximateCount: number;
  /** Rows whose currency has no rate. Left out of every total above. */
  unconverted: CashFlowUnconverted[];
  /** Every incoming row in the period, transfers included, newest first. For the money in list. */
  moneyIn: CashFlowMoneyIn[];
};

const OUT_ORDER: OutLineKey[] = ["paid_bills", "bank_fees", "employee_payouts", "other", "not_explained", "transfers_out"];
const IN_ORDER: InLineKey[] = ["payments_received", "transfers_in"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The bank account chosen in the URL, or null for all accounts. An unknown or malformed id is ignored. */
export function pickAccountId(param: string | null | undefined, accountIds: readonly string[]): string | null {
  if (!param || !UUID.test(param)) return null;
  return accountIds.includes(param) ? param : null;
}

/** One share of a row's converted amount, on one breakdown line. */
type Piece = { line: OutLineKey | InLineKey; minor: number };

type LineTotal = { totalMinor: number; itemCount: number };

export function summariseCashFlow(input: CashFlowInput): CashFlowSummary {
  const { period, base, singleAccount } = input;
  const currencyByCode = new Map(input.currencies.map((c) => [c.code, c]));
  const ratesByCurrency = new Map<string, ExchangeRate[]>();
  for (const r of input.rates) {
    const list = ratesByCurrency.get(r.from_currency) ?? [];
    list.push(r);
    ratesByCurrency.set(r.from_currency, list);
  }

  /** Converts an amount with the rate for its date, or null when the currency has no rate. */
  const convertAt = (amountMinor: number, currencyCode: string, date: string) => {
    const currency = currencyByCode.get(currencyCode);
    if (!currency) return null;
    const choice = pickRate(ratesByCurrency.get(currencyCode) ?? [], currencyCode, date, base.code);
    if (!choice) return null;
    const minor = convertMinor(amountMinor, currency, base, { [currency.code]: choice.rate, [base.code]: 1 });
    return minor === null ? null : { minor, exact: choice.exact };
  };

  const months = new Map(
    monthsInPeriod(period.from, period.to).map((m) => [m, { month: m, inMinor: 0, outMinor: 0, rowCount: 0 }]),
  );
  const outLines = new Map<OutLineKey, LineTotal>();
  const inLines = new Map<InLineKey, LineTotal>();
  const unconverted: CashFlowUnconverted[] = [];
  const moneyIn: CashFlowMoneyIn[] = [];
  let approximateCount = 0;

  /** Books one counted row: its pieces add to the lines, the month and the row count. */
  const count = (row: CashFlowRow, direction: "in" | "out", pieces: Piece[], exact: boolean) => {
    const month = months.get(row.bookedOn.slice(0, 7));
    if (!month) return;
    const lines: Map<string, LineTotal> = direction === "in" ? inLines : outLines;
    let rowTotal = 0;
    for (const piece of pieces) {
      rowTotal += piece.minor;
      const entry = lines.get(piece.line) ?? { totalMinor: 0, itemCount: 0 };
      entry.totalMinor += piece.minor;
      if (piece.minor !== 0) entry.itemCount += 1;
      lines.set(piece.line, entry);
    }
    if (direction === "in") month.inMinor += rowTotal;
    else month.outMinor += rowTotal;
    month.rowCount += 1;
    if (!exact) approximateCount += 1;
  };

  const leave = (row: CashFlowRow, direction: "in" | "out") => {
    unconverted.push({
      id: row.id,
      bookedOn: row.bookedOn,
      description: row.description,
      bankAccountName: row.bankAccountName,
      direction,
      amountMinor: row.amountMinor,
      currencyCode: row.currencyCode,
    });
  };

  for (const row of input.rows) {
    if (row.amountMinor === 0) continue;
    if (row.bookedOn < period.startDate || row.bookedOn > period.endDate) continue;

    if (row.amountMinor > 0) {
      const isTransfer = row.noBillReason === TRANSFER_REASON;
      moneyIn.push({
        id: row.id,
        bookedOn: row.bookedOn,
        description: row.description,
        bankAccountName: row.bankAccountName,
        amountMinor: row.amountMinor,
        currencyCode: row.currencyCode,
        isTransfer,
      });
      // Transfers between accounts net to nothing across all accounts, so they are left out.
      if (isTransfer && !singleAccount) continue;

      const converted = convertAt(row.amountMinor, row.currencyCode, row.bookedOn);
      if (!converted) {
        leave(row, "in");
        continue;
      }
      const line: InLineKey = isTransfer ? "transfers_in" : "payments_received";
      count(row, "in", [{ line, minor: converted.minor }], converted.exact);
      continue;
    }

    const absolute = -row.amountMinor;
    const kind = classifyCharge({ amountMinor: row.amountMinor, noBillReason: row.noBillReason, paymentId: row.paymentId }, row.matchedMinor);

    if (kind.kind === "transfer" && !singleAccount) continue;

    if (kind.kind === "unexplained") {
      // Matched part and remainder are converted separately; the matched part is the whole minus the remainder,
      // so the split always adds up to the whole.
      const whole = convertAt(absolute, row.currencyCode, row.bookedOn);
      const remainder = convertAt(kind.remainingMinor, row.currencyCode, row.bookedOn);
      if (!whole || !remainder) {
        leave(row, "out");
        continue;
      }
      count(
        row,
        "out",
        [
          { line: "paid_bills", minor: whole.minor - remainder.minor },
          { line: "not_explained", minor: remainder.minor },
        ],
        whole.exact,
      );
      continue;
    }

    const line: OutLineKey =
      kind.kind === "employee_payout"
        ? "employee_payouts"
        : kind.kind === "transfer"
          ? "transfers_out"
          : kind.kind === "bank_fee"
            ? "bank_fees"
            : kind.kind === "other"
              ? "other"
              : "paid_bills";
    const converted = convertAt(absolute, row.currencyCode, row.bookedOn);
    if (!converted) {
      leave(row, "out");
      continue;
    }
    count(row, "out", [{ line, minor: converted.minor }], converted.exact);
  }

  const monthRows = [...months.values()];
  const inMinor = monthRows.reduce((sum, m) => sum + m.inMinor, 0);
  const outMinor = monthRows.reduce((sum, m) => sum + m.outMinor, 0);

  // Transfer lines only exist in the one-account view, where they are money that really entered or left it.
  const lineRows = <K extends string>(keys: K[], labels: Record<K, string>, lines: Map<K, LineTotal>, total: number): CashFlowLine<K>[] =>
    keys.map((key) => {
      const entry = lines.get(key) ?? { totalMinor: 0, itemCount: 0 };
      return { key, label: labels[key], totalMinor: entry.totalMinor, itemCount: entry.itemCount, share: total > 0 ? entry.totalMinor / total : 0 };
    });
  const shownOut = OUT_ORDER.filter((key) => key !== "transfers_out" || singleAccount);
  const shownIn = IN_ORDER.filter((key) => key !== "transfers_in" || singleAccount);

  return {
    totals: { inMinor, outMinor, differenceMinor: inMinor - outMinor },
    months: monthRows.map((m) => ({ ...m, differenceMinor: m.inMinor - m.outMinor })),
    outLines: lineRows(shownOut, OUT_LINE_LABELS, outLines, outMinor),
    inLines: lineRows(shownIn, IN_LINE_LABELS, inLines, inMinor),
    approximateCount,
    unconverted: unconverted.sort((a, b) => b.bookedOn.localeCompare(a.bookedOn) || a.id.localeCompare(b.id)),
    moneyIn: moneyIn.sort((a, b) => b.bookedOn.localeCompare(a.bookedOn) || a.id.localeCompare(b.id)),
  };
}
