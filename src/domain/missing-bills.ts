// Rules for the missing-bill alerts and the Reconcile card. Pure functions, no database access.

import { formatMonth } from "./format";

/** "2026-12-31" -> "2026-W53" (ISO 8601 week-numbering year, so late December can belong to week 1). */
export function isoWeekKey(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  // The Thursday of this ISO week decides which year the week belongs to.
  const weekday = (date.getUTCDay() + 6) % 7; // Monday = 0
  date.setUTCDate(date.getUTCDate() - weekday + 3);
  const isoYear = date.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstWeekday = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstWeekday + 3);
  const week = 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * 86400000));
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/** "2026-01-05" -> "2025-12". The calendar month before the given date. */
export function previousMonth(localDate: string): string {
  const [y, m] = localDate.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** "2026-12-18" minus n days -> "2026-12-11". */
export function addDays(localDate: string, days: number): string {
  const [y, m, d] = localDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** How many months one bill of each cycle covers. "none" vendors are never expected to bill. */
const cycleMonths: Partial<Record<string, number>> = { monthly: 1, quarterly: 3, yearly: 12 };

/** "2026-11", 3 -> "2026-09". The first month of the window of `months` months that ends in `month`. */
export function windowStartMonth(month: string, months: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) - (months - 1);
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The earliest bill date any vendor's window can need for `month`: the first day of the 12-month window. */
export function billsReadFrom(month: string): string {
  return `${windowStartMonth(month, 12)}-01`;
}

/** "2026-11", 1 -> "November 2026"; "2026-11", 3 -> "Sep – Nov 2026"; across a year: "Dec 2025 – Nov 2026". */
export function windowLabel(month: string, months: number): string {
  if (months === 1) return formatMonth(`${month}-01`);
  const start = windowStartMonth(month, months);
  const short = (ym: string) => {
    const [y, m] = ym.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  };
  const startYear = start.slice(0, 4);
  const endYear = month.slice(0, 4);
  return startYear === endYear
    ? `${short(start)} – ${short(month)} ${endYear}`
    : `${short(start)} ${startYear} – ${short(month)} ${endYear}`;
}

export type ExpectedVendor = { id: string; name: string; billing_cycle: string; created_at: string };
export type BillLite = { vendor_id: string; bill_date: string; status: "unpaid" | "paid" | "void" };
export type MissingVendor = { id: string; name: string; cycle: string; windowLabel: string };

/**
 * Vendors with a billing cycle and no non-void bill dated in their window ending in `month` ("2026-11").
 * A monthly vendor's window is that month, quarterly covers 3 months, yearly 12.
 * A vendor created after the window's last day is skipped: it could not have billed yet.
 * Sorted by name.
 */
export function missingExpectedVendors(input: { vendors: ExpectedVendor[]; bills: BillLite[]; month: string }): MissingVendor[] {
  const billMonths = new Map<string, string[]>();
  for (const b of input.bills) {
    if (b.status === "void") continue;
    billMonths.set(b.vendor_id, [...(billMonths.get(b.vendor_id) ?? []), b.bill_date.slice(0, 7)]);
  }
  return input.vendors
    .flatMap((v) => {
      const months = cycleMonths[v.billing_cycle];
      if (months === undefined) return [];
      // created_at's year-month is not later than `month` exactly when it was created on or before that month's last day
      if (v.created_at.slice(0, 7) > input.month) return [];
      const start = windowStartMonth(input.month, months);
      const billed = (billMonths.get(v.id) ?? []).some((ym) => ym >= start && ym <= input.month);
      return billed ? [] : [{ id: v.id, name: v.name, cycle: v.billing_cycle, windowLabel: windowLabel(input.month, months) }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type ChargeLite = {
  id: string;
  booked_on: string;
  description: string;
  amount_minor: number; // negative for money out
  currency_code: string;
  no_bill_reason: string | null;
  payment_id: string | null;
  /** Sum of reconciliation matches already allocated to this charge, in its own currency. */
  matchedMinor: number;
};

export type ChargeNeedingBill = {
  id: string;
  bookedOn: string;
  description: string;
  currencyCode: string;
  /** Money out, as a positive number of minor units. */
  amountMinor: number;
  remainingMinor: number;
};

/**
 * Money-out charges older than `minAgeDays` (counted from `today`) that have no bill
 * allocated, are not marked "no bill needed", and are not employee payouts.
 * Oldest first.
 */
export function chargesNeedingBill(input: { charges: ChargeLite[]; today: string; minAgeDays: number }): ChargeNeedingBill[] {
  const cutoff = addDays(input.today, -input.minAgeDays);
  return input.charges
    .filter((c) => c.amount_minor < 0 && c.no_bill_reason === null && c.payment_id === null)
    .filter((c) => c.booked_on <= cutoff)
    .map((c) => {
      const amountMinor = -c.amount_minor;
      return {
        id: c.id,
        bookedOn: c.booked_on,
        description: c.description,
        currencyCode: c.currency_code,
        amountMinor,
        remainingMinor: amountMinor - c.matchedMinor,
      };
    })
    .filter((c) => c.remainingMinor > 0)
    .sort((a, b) => (a.bookedOn < b.bookedOn ? -1 : a.bookedOn > b.bookedOn ? 1 : 0));
}
