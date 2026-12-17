import { describe, expect, it } from "vitest";
import { addDays, billsReadFrom, chargesNeedingBill, isoWeekKey, missingExpectedVendors, previousMonth, windowLabel, windowStartMonth, type ChargeLite } from "./missing-bills";

describe("isoWeekKey", () => {
  it("numbers weeks in the ISO year, including year-end weeks that belong to the next or previous year", () => {
    expect(isoWeekKey("2026-12-31")).toBe("2026-W53"); // Thursday; 2026 has 53 ISO weeks
    expect(isoWeekKey("2027-01-01")).toBe("2026-W53"); // Friday, still week 53 of 2026
    expect(isoWeekKey("2027-01-04")).toBe("2027-W01"); // Monday of 2027-W01
    expect(isoWeekKey("2020-12-31")).toBe("2020-W53");
    expect(isoWeekKey("2021-01-03")).toBe("2020-W53"); // Sunday
    expect(isoWeekKey("2021-01-04")).toBe("2021-W01");
  });

  it("gives Monday and Sunday of one week the same key", () => {
    expect(isoWeekKey("2026-12-21")).toBe("2026-W52");
    expect(isoWeekKey("2026-12-27")).toBe("2026-W52");
    expect(isoWeekKey("2026-12-18")).toBe("2026-W51");
  });
});

describe("previousMonth", () => {
  it("is the calendar month before the date", () => {
    expect(previousMonth("2026-12-21")).toBe("2026-11");
    expect(previousMonth("2026-01-05")).toBe("2025-12");
    expect(previousMonth("2026-03-31")).toBe("2026-02");
  });
});

describe("addDays", () => {
  it("steps back across month and year boundaries", () => {
    expect(addDays("2026-12-18", -7)).toBe("2026-12-11");
    expect(addDays("2027-01-03", -7)).toBe("2026-12-27");
  });
});

describe("windowStartMonth and billsReadFrom", () => {
  it("counts back N months including the month itself", () => {
    expect(windowStartMonth("2026-11", 1)).toBe("2026-11");
    expect(windowStartMonth("2026-11", 3)).toBe("2026-09");
    expect(windowStartMonth("2026-11", 12)).toBe("2025-12");
    expect(windowStartMonth("2026-01", 3)).toBe("2025-11");
    expect(windowStartMonth("2026-01", 12)).toBe("2025-02");
  });

  it("reads bills from the first day of the 12-month window", () => {
    expect(billsReadFrom("2026-11")).toBe("2025-12-01");
  });
});

describe("windowLabel", () => {
  it("names a single month in words", () => {
    expect(windowLabel("2026-11", 1)).toBe("November 2026");
  });

  it("names a window inside one year", () => {
    expect(windowLabel("2026-11", 3)).toBe("Sep – Nov 2026");
  });

  it("names a window across the year boundary with both years", () => {
    expect(windowLabel("2026-11", 12)).toBe("Dec 2025 – Nov 2026");
    expect(windowLabel("2026-03", 3)).toBe("Jan – Mar 2026");
  });
});

const vendor = (over: Partial<{ id: string; name: string; billing_cycle: string; created_at: string }> = {}) => ({
  id: "v1",
  name: "Telnyx",
  billing_cycle: "monthly",
  created_at: "2026-01-10T09:00:00Z",
  ...over,
});

describe("missingExpectedVendors", () => {
  it("lists vendors with a cycle and no bill in their window, sorted by name, with the window label", () => {
    const result = missingExpectedVendors({
      vendors: [
        vendor({ id: "a", name: "Meta" }),
        vendor({ id: "b", name: "Google Workspace" }),
        vendor({ id: "c", name: "Telnyx" }),
        vendor({ id: "d", name: "No cycle", billing_cycle: "none" }),
      ],
      bills: [{ vendor_id: "c", bill_date: "2026-11-03", status: "paid" }],
      month: "2026-11",
    });
    expect(result).toEqual([
      { id: "b", name: "Google Workspace", cycle: "monthly", windowLabel: "November 2026" },
      { id: "a", name: "Meta", cycle: "monthly", windowLabel: "November 2026" },
    ]);
  });

  it("ignores a vendor with cycle none, whatever its bills", () => {
    expect(missingExpectedVendors({ vendors: [vendor({ billing_cycle: "none" })], bills: [], month: "2026-11" })).toEqual([]);
  });

  it("counts a monthly bill only when it is dated in that month and not void", () => {
    const vendors = [vendor({ id: "v", name: "Telnyx" })];
    const missing = (bills: { vendor_id: string; bill_date: string; status: "unpaid" | "paid" | "void" }[]) =>
      missingExpectedVendors({ vendors, bills, month: "2026-11" });
    expect(missing([{ vendor_id: "v", bill_date: "2026-10-31", status: "paid" }])).toHaveLength(1);
    expect(missing([{ vendor_id: "v", bill_date: "2026-12-01", status: "paid" }])).toHaveLength(1);
    expect(missing([{ vendor_id: "v", bill_date: "2026-11-01", status: "void" }])).toHaveLength(1);
    expect(missing([{ vendor_id: "v", bill_date: "2026-11-30", status: "unpaid" }])).toEqual([]);
  });

  it("treats a quarterly vendor as covered by a bill in any of the last three months", () => {
    const vendors = [vendor({ id: "q", name: "Quarterly", billing_cycle: "quarterly" })];
    const bill = (bill_date: string) => [{ vendor_id: "q", bill_date, status: "paid" as const }];
    expect(missingExpectedVendors({ vendors, bills: bill("2026-09-01"), month: "2026-11" })).toEqual([]);
    expect(missingExpectedVendors({ vendors, bills: bill("2026-11-15"), month: "2026-11" })).toEqual([]);
    // August is just outside the Sep–Nov window.
    expect(missingExpectedVendors({ vendors, bills: bill("2026-08-31"), month: "2026-11" })).toEqual([
      { id: "q", name: "Quarterly", cycle: "quarterly", windowLabel: "Sep – Nov 2026" },
    ]);
  });

  it("treats a yearly vendor as covered by a bill in any of the last twelve months, across the year boundary", () => {
    const vendors = [vendor({ id: "y", name: "Domain", billing_cycle: "yearly" })];
    const bill = (bill_date: string) => [{ vendor_id: "y", bill_date, status: "paid" as const }];
    expect(missingExpectedVendors({ vendors, bills: bill("2025-12-01"), month: "2026-11" })).toEqual([]);
    expect(missingExpectedVendors({ vendors, bills: bill("2025-11-30"), month: "2026-11" })).toEqual([
      { id: "y", name: "Domain", cycle: "yearly", windowLabel: "Dec 2025 – Nov 2026" },
    ]);
    // The window for January 2026 starts in February 2025.
    expect(missingExpectedVendors({ vendors, bills: bill("2025-02-01"), month: "2026-01" })).toEqual([]);
    expect(missingExpectedVendors({ vendors, bills: bill("2025-01-31"), month: "2026-01" })).toHaveLength(1);
  });

  it("does not let a void bill cover a quarterly or yearly window", () => {
    const vendors = [vendor({ id: "q", name: "Quarterly", billing_cycle: "quarterly" })];
    expect(missingExpectedVendors({ vendors, bills: [{ vendor_id: "q", bill_date: "2026-10-01", status: "void" }], month: "2026-11" })).toHaveLength(1);
  });

  it("skips a vendor created after the window's last day", () => {
    const vendors = [vendor({ id: "new", name: "New", created_at: "2026-12-01T00:30:00Z" })];
    expect(missingExpectedVendors({ vendors, bills: [], month: "2026-11" })).toEqual([]);
  });

  it("includes a vendor created on the last day of the window's last month", () => {
    const vendors = [vendor({ id: "late", name: "Late", created_at: "2026-11-30T23:00:00Z" })];
    expect(missingExpectedVendors({ vendors, bills: [], month: "2026-11" })).toEqual([
      { id: "late", name: "Late", cycle: "monthly", windowLabel: "November 2026" },
    ]);
  });

  it("includes a quarterly vendor created in the window's first month, since it is created before the window ends", () => {
    const vendors = [vendor({ id: "q", name: "Quarterly", billing_cycle: "quarterly", created_at: "2026-09-15T10:00:00Z" })];
    expect(missingExpectedVendors({ vendors, bills: [], month: "2026-11" })).toHaveLength(1);
  });
});

const charge = (over: Partial<ChargeLite> = {}): ChargeLite => ({
  id: "c1",
  booked_on: "2026-12-01",
  description: "STRIPE PAYOUT",
  amount_minor: -5000,
  currency_code: "CAD",
  no_bill_reason: null,
  payment_id: null,
  matchedMinor: 0,
  ...over,
});

describe("chargesNeedingBill", () => {
  const today = "2026-12-18"; // cutoff: booked on or before 2026-12-11

  it("keeps money-out charges older than 7 days with nothing allocated", () => {
    const result = chargesNeedingBill({ charges: [charge()], today, minAgeDays: 7 });
    expect(result).toEqual([
      { id: "c1", bookedOn: "2026-12-01", description: "STRIPE PAYOUT", currencyCode: "CAD", amountMinor: 5000, remainingMinor: 5000 },
    ]);
  });

  it("skips charges younger than 7 days and keeps one exactly 7 days old", () => {
    const charges = [charge({ id: "young", booked_on: "2026-12-12" }), charge({ id: "edge", booked_on: "2026-12-11" })];
    expect(chargesNeedingBill({ charges, today, minAgeDays: 7 }).map((c) => c.id)).toEqual(["edge"]);
  });

  it("skips money in", () => {
    expect(chargesNeedingBill({ charges: [charge({ amount_minor: 5000 })], today, minAgeDays: 7 })).toEqual([]);
  });

  it("skips charges marked no bill needed", () => {
    expect(chargesNeedingBill({ charges: [charge({ no_bill_reason: "Bank fee" })], today, minAgeDays: 7 })).toEqual([]);
  });

  it("skips employee payouts (matched to a Wise payment)", () => {
    expect(chargesNeedingBill({ charges: [charge({ payment_id: "p1" })], today, minAgeDays: 7 })).toEqual([]);
  });

  it("skips fully matched charges and reports the part still unmatched", () => {
    const charges = [charge({ id: "full", matchedMinor: 5000 }), charge({ id: "part", matchedMinor: 1200 })];
    expect(chargesNeedingBill({ charges, today, minAgeDays: 7 })).toEqual([
      { id: "part", bookedOn: "2026-12-01", description: "STRIPE PAYOUT", currencyCode: "CAD", amountMinor: 5000, remainingMinor: 3800 },
    ]);
  });

  it("sorts oldest first", () => {
    const charges = [charge({ id: "b", booked_on: "2026-12-05" }), charge({ id: "a", booked_on: "2026-11-20" }), charge({ id: "c", booked_on: "2026-12-01" })];
    expect(chargesNeedingBill({ charges, today, minAgeDays: 7 }).map((c) => c.id)).toEqual(["a", "c", "b"]);
  });
});
