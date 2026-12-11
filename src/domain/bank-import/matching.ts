// Suggests which unpaid bills a charge might have paid. A suggestion is never applied on its own:
// a person always confirms it.
//
// A bill is a candidate only when its amount fits the charge and a date is within 7 days.
//  - Amount: the same currency and exactly the same remaining amount, or a different currency that
//    is within 3% of the bill after converting the charge on its own date (no rate = no candidate).
//  - Date: the bill date or the due date is within 7 days of the charge.
//  - Vendor: the vendor name or an alias appears in the description or counterparty (adds to the score).

import type { CurrencyTable } from "./mapping";

export const MATCH_WINDOW_DAYS = 7;
export const CONVERTED_TOLERANCE = 0.03;
export const MAX_SUGGESTIONS = 3;

export type MatchCharge = {
  id: string;
  bookedOn: string;
  description: string;
  counterparty: string | null;
  currencyCode: string;
  /** Unallocated amount of the charge, as a positive number of minor units. */
  remainingMinor: number;
};

export type MatchBill = {
  id: string;
  vendorName: string;
  aliases: readonly string[];
  billDate: string;
  dueDate: string | null;
  currencyCode: string;
  /** Unpaid amount of the bill, in minor units of its currency. */
  remainingMinor: number;
};

export type MatchContext = {
  currencies: CurrencyTable;
  /**
   * How many units of the base currency one unit of each currency was worth on the charge's date
   * (the base currency itself is 1). Missing codes mean no rate, so a cross-currency bill is skipped.
   */
  rates: Readonly<Record<string, number>>;
};

export type Suggestion = {
  billId: string;
  score: number;
  reasons: string[];
  /** The reasons joined for display, e.g. "Same amount · 1 day apart · 'AWS' in description". */
  reason: string;
};

const DAY_MS = 86_400_000;

/** Whole days between two YYYY-MM-DD dates, always positive. */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round(Math.abs(Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / DAY_MS);
}

/** Whether a charge and a bill agree on amount: exact in the same currency, within 3% after conversion otherwise. */
export function amountMatch(charge: MatchCharge, bill: MatchBill, ctx: MatchContext) {
  if (charge.currencyCode === bill.currencyCode) {
    return charge.remainingMinor === bill.remainingMinor ? { kind: "exact" as const } : null;
  }

  const fromRate = ctx.rates[charge.currencyCode];
  const toRate = ctx.rates[bill.currencyCode];
  const fromPlaces = ctx.currencies[charge.currencyCode];
  const toPlaces = ctx.currencies[bill.currencyCode];
  if (!fromRate || !toRate || fromPlaces === undefined || toPlaces === undefined) return null;

  const converted = (charge.remainingMinor / 10 ** fromPlaces) * (fromRate / toRate) * 10 ** toPlaces;
  const gap = Math.abs(converted - bill.remainingMinor) / bill.remainingMinor;
  return gap <= CONVERTED_TOLERANCE ? { kind: "converted" as const } : null;
}

function vendorMatch(charge: MatchCharge, bill: MatchBill): string | null {
  const terms = [bill.vendorName, ...bill.aliases].map((t) => t.trim()).filter((t) => t.length > 0);
  const description = charge.description.toLowerCase();
  const counterparty = (charge.counterparty ?? "").toLowerCase();
  for (const term of terms) {
    const lower = term.toLowerCase();
    if (description.includes(lower)) return `'${term}' in description`;
    if (counterparty.includes(lower)) return `'${term}' in counterparty`;
  }
  return null;
}

/** The top suggestions for one charge, best first. Bills with nothing left to pay are ignored. */
export function suggestBills(charge: MatchCharge, bills: readonly MatchBill[], ctx: MatchContext): Suggestion[] {
  if (charge.remainingMinor <= 0) return [];

  const scored: (Suggestion & { days: number })[] = [];
  for (const bill of bills) {
    if (bill.remainingMinor <= 0) continue;

    const amount = amountMatch(charge, bill, ctx);
    if (!amount) continue;

    const days = Math.min(
      daysBetween(charge.bookedOn, bill.billDate),
      bill.dueDate ? daysBetween(charge.bookedOn, bill.dueDate) : Number.POSITIVE_INFINITY,
    );
    if (days > MATCH_WINDOW_DAYS) continue;

    const reasons: string[] = [];
    let score = 0;

    if (amount.kind === "exact") {
      score += 50;
      reasons.push("Same amount");
    } else {
      score += 30;
      reasons.push("Within 3% after conversion");
    }

    score += 30 - 3 * days;
    reasons.push(days === 0 ? "Same day" : `${days} day${days === 1 ? "" : "s"} apart`);

    const vendor = vendorMatch(charge, bill);
    if (vendor) {
      score += 20;
      reasons.push(vendor);
    }

    scored.push({ billId: bill.id, score, reasons, reason: reasons.join(" · "), days });
  }

  scored.sort((a, b) => b.score - a.score || a.days - b.days || a.billId.localeCompare(b.billId));
  return scored.slice(0, MAX_SUGGESTIONS).map(({ billId, score, reasons, reason }) => ({ billId, score, reasons, reason }));
}
