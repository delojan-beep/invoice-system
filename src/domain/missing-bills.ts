// Rules for the missing-bill alerts and the Reconcile card. Pure functions, no database access.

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

export type ExpectedVendor = { id: string; name: string; expected_monthly: boolean; created_at: string };
export type BillLite = { vendor_id: string; bill_date: string; status: "unpaid" | "paid" | "void" };

/**
 * Vendors ticked "expected monthly" that had no bill dated in `month` ("2026-11").
 * A vendor created after that month ended is skipped: it could not have billed yet.
 * Void bills do not count. Sorted by name.
 */
export function missingExpectedVendors(input: { vendors: ExpectedVendor[]; bills: BillLite[]; month: string }) {
  const billed = new Set(
    input.bills.filter((b) => b.status !== "void" && b.bill_date.slice(0, 7) === input.month).map((b) => b.vendor_id),
  );
  return input.vendors
    .filter((v) => v.expected_monthly)
    // created_at's date (UTC) is on or before the month's last day exactly when its year-month is not later than `month`
    .filter((v) => v.created_at.slice(0, 7) <= input.month)
    .filter((v) => !billed.has(v.id))
    .map((v) => ({ id: v.id, name: v.name }))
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
