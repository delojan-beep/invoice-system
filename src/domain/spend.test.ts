import { describe, expect, it } from "vitest";
import { classifyCharge, parsePeriod, pickRate, summariseSpend, type ExchangeRate, type SpendBill, type SpendCharge } from "./spend";

const CAD = { code: "CAD", symbol: "CA$", decimal_places: 2 };
const USD = { code: "USD", symbol: "US$", decimal_places: 2 };
const LKR = { code: "LKR", symbol: "Rs", decimal_places: 2 };
const JPY = { code: "JPY", symbol: "¥", decimal_places: 0 };
const CURRENCIES = [CAD, USD, LKR, JPY];

const rate = (rate_date: string, from_currency: string, value: number): ExchangeRate => ({ rate_date, from_currency, rate: value });

const vendorA = { id: "v-a", name: "Alpha Hosting" };
const vendorB = { id: "v-b", name: "Beta Office" };
const catRent = { id: "c-rent", name: "Rent" };
const catFees = { id: "c-fees", name: "Bank fees" };
const catOther = { id: "c-other", name: "Other" };
const CATEGORIES = [catRent, catFees, catOther];

function bill(overrides: Partial<SpendBill> & Pick<SpendBill, "id" | "billDate" | "amountMinor" | "currencyCode">): SpendBill {
  return { status: "unpaid", vendor: vendorA, category: catRent, project: null, ...overrides };
}

/** A money-out bank row. Amounts are given as money out (positive) and stored negative, as the table does. */
function charge(overrides: Partial<SpendCharge> & Pick<SpendCharge, "id" | "bookedOn" | "currencyCode"> & { out: number }): SpendCharge {
  const { out, ...rest } = overrides;
  return {
    description: "Bank charge",
    amountMinor: -out,
    noBillReason: "Bank fee",
    paymentId: null,
    matchedMinor: 0,
    ...rest,
  };
}

const PERIOD = parsePeriod("2026-01", "2026-03", new Date("2026-12-16T12:00:00Z"));

function summarise(
  bills: SpendBill[],
  rates: ExchangeRate[] = [],
  period = PERIOD,
  charges: SpendCharge[] = [],
  categories = CATEGORIES,
) {
  return summariseSpend({ period, base: CAD, currencies: CURRENCIES, rates, bills, charges, categories });
}

describe("pickRate", () => {
  const rates = [rate("2026-03-10", "USD", 1.35), rate("2026-03-12", "USD", 1.4), rate("2026-03-20", "USD", 1.45)];

  it("uses the rate on the bill date when there is one", () => {
    expect(pickRate(rates, "USD", "2026-03-12", "CAD")).toEqual({ rate: 1.4, rateDate: "2026-03-12", exact: true });
  });

  it("falls back to the nearest earlier rate", () => {
    expect(pickRate(rates, "USD", "2026-03-15", "CAD")).toEqual({ rate: 1.4, rateDate: "2026-03-12", exact: false });
  });

  it("falls back to the nearest later rate when none is earlier", () => {
    expect(pickRate(rates, "USD", "2026-03-01", "CAD")).toEqual({ rate: 1.35, rateDate: "2026-03-10", exact: false });
  });

  it("returns null when the currency has no rate at all", () => {
    expect(pickRate(rates, "LKR", "2026-03-12", "CAD")).toBeNull();
    expect(pickRate([], "USD", "2026-03-12", "CAD")).toBeNull();
  });

  it("treats the base currency as rate 1 on the bill date, exactly", () => {
    expect(pickRate([], "CAD", "2026-03-12", "CAD")).toEqual({ rate: 1, rateDate: "2026-03-12", exact: true });
  });

  it("ignores rates for other currencies", () => {
    expect(pickRate([rate("2026-03-12", "LKR", 0.005)], "USD", "2026-03-12", "CAD")).toBeNull();
  });
});

describe("classifyCharge", () => {
  const out = (amountMinor: number, extra: { noBillReason?: string | null; paymentId?: string | null } = {}) => ({
    amountMinor: -amountMinor,
    noBillReason: extra.noBillReason ?? null,
    paymentId: extra.paymentId ?? null,
  });

  it("treats money in as never part of spend, whatever its reason", () => {
    expect(classifyCharge({ amountMinor: 500, noBillReason: "Bank fee", paymentId: null }, 0)).toEqual({ kind: "money_in" });
    expect(classifyCharge({ amountMinor: 0, noBillReason: null, paymentId: null }, 0)).toEqual({ kind: "money_in" });
  });

  it("leaves out an employee payout recognised by payment id", () => {
    expect(classifyCharge(out(9000, { paymentId: "p-1" }), 0)).toEqual({ kind: "employee_payout" });
  });

  it("leaves out an employee payout marked with the reason", () => {
    expect(classifyCharge(out(9000, { noBillReason: "Employee payout" }), 0)).toEqual({ kind: "employee_payout" });
  });

  it("leaves out a transfer between own accounts", () => {
    expect(classifyCharge(out(9000, { noBillReason: "Transfer between own accounts" }), 0)).toEqual({ kind: "transfer" });
  });

  it("counts a bank fee at its full amount", () => {
    expect(classifyCharge(out(1500, { noBillReason: "Bank fee" }), 0)).toEqual({ kind: "bank_fee", amountMinor: 1500 });
  });

  it("counts an 'Other: ...' reason at its full amount", () => {
    expect(classifyCharge(out(2500, { noBillReason: "Other: wire to landlord" }), 0)).toEqual({ kind: "other", amountMinor: 2500 });
  });

  it("counts unknown reason text as other, not as unexplained", () => {
    expect(classifyCharge(out(700, { noBillReason: "Something new" }), 0)).toEqual({ kind: "other", amountMinor: 700 });
  });

  it("returns the full amount as unexplained when there is no reason and no match", () => {
    expect(classifyCharge(out(4000), 0)).toEqual({ kind: "unexplained", remainingMinor: 4000 });
  });

  it("returns matched when the whole charge is allocated to bills", () => {
    expect(classifyCharge(out(4000), 4000)).toEqual({ kind: "matched" });
  });

  it("returns matched when the allocation is more than the charge", () => {
    expect(classifyCharge(out(4000), 4100)).toEqual({ kind: "matched" });
  });

  it("returns the unmatched remainder of a partly matched charge", () => {
    expect(classifyCharge(out(4000), 2750)).toEqual({ kind: "unexplained", remainingMinor: 1250 });
  });
});

describe("summariseSpend conversion", () => {
  it("converts 2-decimal LKR bills with the rate on their date", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 25000000, currencyCode: "LKR" })],
      [rate("2026-02-10", "LKR", 0.005)],
    );
    // Rs 250,000.00 at 0.005 CAD per LKR is CA$ 1,250.00.
    expect(summary.totalMinor).toBe(125000);
    expect(summary.itemCount).toBe(1);
    expect(summary.approximateCount).toBe(0);
  });

  it("converts 0-decimal JPY bills", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 1500, currencyCode: "JPY" })],
      [rate("2026-02-10", "JPY", 0.0092)],
    );
    // JPY 1,500 at 0.0092 is CA$ 13.80.
    expect(summary.totalMinor).toBe(1380);
  });

  it("rounds half away from zero", () => {
    // 1 cent at 0.5 is half a cent, which rounds up to 1.
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 1, currencyCode: "USD" })],
      [rate("2026-02-10", "USD", 0.5)],
    );
    expect(summary.totalMinor).toBe(1);
  });

  it("counts a bill converted with an earlier rate as approximate", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-15", amountMinor: 10000, currencyCode: "USD" })],
      [rate("2026-02-10", "USD", 1.4)],
    );
    expect(summary.totalMinor).toBe(14000);
    expect(summary.approximateCount).toBe(1);
  });

  it("counts a bill converted with a later rate as approximate", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-01", amountMinor: 10000, currencyCode: "USD" })],
      [rate("2026-02-10", "USD", 1.4)],
    );
    expect(summary.totalMinor).toBe(14000);
    expect(summary.approximateCount).toBe(1);
  });

  it("uses base-currency bills as they are, without a rate", () => {
    const summary = summarise([bill({ id: "1", billDate: "2026-02-10", amountMinor: 4250, currencyCode: "CAD" })]);
    expect(summary.totalMinor).toBe(4250);
    expect(summary.approximateCount).toBe(0);
  });

  it("lists bills with no rate as unconverted and leaves them out of every total", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2026-02-10", amountMinor: 10000, currencyCode: "CAD" }),
      bill({ id: "2", billDate: "2026-02-11", amountMinor: 99900, currencyCode: "LKR", vendor: vendorB }),
    ]);
    expect(summary.totalMinor).toBe(10000);
    expect(summary.itemCount).toBe(1);
    expect(summary.categories.reduce((n, c) => n + c.itemCount, 0)).toBe(1);
    expect(summary.vendors.map((v) => v.name)).toEqual(["Alpha Hosting"]);
    expect(summary.unconverted).toEqual([
      { kind: "bill", id: "2", billDate: "2026-02-11", vendorName: "Beta Office", amountMinor: 99900, currencyCode: "LKR" },
    ]);
  });

  it("converts a foreign-currency bank fee with the rate on its booking date", () => {
    const summary = summarise(
      [],
      [rate("2026-02-10", "USD", 1.4)],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-10", currencyCode: "USD", out: 1000 })],
    );
    expect(summary.totalMinor).toBe(1400);
    expect(summary.itemCount).toBe(1);
    expect(summary.approximateCount).toBe(0);
  });

  it("lists a charge with no rate as unconverted, with its kind, and leaves it out of the total", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 500, currencyCode: "CAD" })],
      [],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-11", currencyCode: "LKR", out: 99900, description: "WISE FEE" })],
    );
    expect(summary.totalMinor).toBe(500);
    expect(summary.itemCount).toBe(1);
    expect(summary.unconverted).toEqual([
      { kind: "charge", id: "t1", bookedOn: "2026-02-11", description: "WISE FEE", amountMinor: 99900, currencyCode: "LKR" },
    ]);
  });
});

describe("summariseSpend bank charges", () => {
  it("counts a bank fee in the 'Bank fees' category and a bill in that category as one row", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 3000, currencyCode: "CAD", category: catFees })],
      [],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 1000, noBillReason: "Bank fee" })],
    );
    expect(summary.categories).toEqual([
      { id: "c-fees", name: "Bank fees", totalMinor: 4000, itemCount: 2, share: 1 },
    ]);
  });

  it("merges 'Other' charges with the existing category ignoring case and spaces", () => {
    const summary = summarise(
      [],
      [],
      PERIOD,
      [
        charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 1000, noBillReason: "Other: parking" }),
        charge({ id: "t2", bookedOn: "2026-02-13", currencyCode: "CAD", out: 500, noBillReason: "Other: tolls" }),
      ],
      [{ id: "c-other", name: "  OTHER " }],
    );
    expect(summary.categories).toEqual([{ id: "c-other", name: "  OTHER ", totalMinor: 1500, itemCount: 2, share: 1 }]);
  });

  it("shows 'Bank fees' and 'Other' with a null id when no such category exists", () => {
    const summary = summarise(
      [],
      [],
      PERIOD,
      [
        charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 1000, noBillReason: "Bank fee" }),
        charge({ id: "t2", bookedOn: "2026-02-13", currencyCode: "CAD", out: 500, noBillReason: "Other: tolls" }),
      ],
      [catRent],
    );
    expect(summary.categories).toEqual([
      { id: null, name: "Bank fees", totalMinor: 1000, itemCount: 1, share: 1000 / 1500 },
      { id: null, name: "Other", totalMinor: 500, itemCount: 1, share: 500 / 1500 },
    ]);
  });

  it("counts a part-matched charge only for its unmatched remainder, which is not in the total", () => {
    const summary = summarise(
      [],
      [],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 4000, noBillReason: null, matchedMinor: 2750 })],
    );
    expect(summary.totalMinor).toBe(0);
    expect(summary.itemCount).toBe(0);
    expect(summary.unexplained).toEqual({ count: 1, totalMinor: 1250, unconvertedCount: 0 });
  });

  it("leaves a fully matched charge out of every figure", () => {
    const summary = summarise(
      [],
      [],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 4000, noBillReason: null, matchedMinor: 4000 })],
    );
    expect(summary.totalMinor).toBe(0);
    expect(summary.unexplained).toEqual({ count: 0, totalMinor: 0, unconvertedCount: 0 });
    expect(summary.vendors).toEqual([]);
  });

  it("leaves out employee payouts, transfers and money in", () => {
    const summary = summarise(
      [],
      [],
      PERIOD,
      [
        charge({ id: "p", bookedOn: "2026-02-12", currencyCode: "CAD", out: 9000, noBillReason: "Employee payout" }),
        charge({ id: "by-id", bookedOn: "2026-02-12", currencyCode: "CAD", out: 9000, noBillReason: null, paymentId: "pay-1" }),
        charge({ id: "x", bookedOn: "2026-02-12", currencyCode: "CAD", out: 9000, noBillReason: "Transfer between own accounts" }),
        charge({ id: "in", bookedOn: "2026-02-12", currencyCode: "CAD", out: -9000, noBillReason: "Bank fee" }),
      ],
    );
    expect(summary.totalMinor).toBe(0);
    expect(summary.itemCount).toBe(0);
    expect(summary.unexplained.count).toBe(0);
    expect(summary.categories).toEqual([]);
  });

  it("keeps unexplained charges out of the total, the months and the categories", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 500, currencyCode: "CAD" })],
      [],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 2000, noBillReason: null })],
    );
    expect(summary.totalMinor).toBe(500);
    expect(summary.months[1]).toEqual({ month: "2026-02", totalMinor: 500, itemCount: 1 });
    expect(summary.unexplained).toEqual({ count: 1, totalMinor: 2000, unconvertedCount: 0 });
  });

  it("totals unexplained charges converted, and counts those without a rate separately", () => {
    const summary = summarise(
      [],
      [rate("2026-02-12", "USD", 1.4)],
      PERIOD,
      [
        charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "USD", out: 1000, noBillReason: null }),
        charge({ id: "t2", bookedOn: "2026-02-12", currencyCode: "LKR", out: 99900, noBillReason: null }),
      ],
    );
    expect(summary.unexplained).toEqual({ count: 2, totalMinor: 1400, unconvertedCount: 1 });
    expect(summary.unconverted).toEqual([]);
  });

  it("counts an earlier-rate bank fee as approximate", () => {
    const summary = summarise(
      [],
      [rate("2026-02-10", "USD", 1.4)],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-15", currencyCode: "USD", out: 1000, noBillReason: "Bank fee" })],
    );
    expect(summary.approximateCount).toBe(1);
  });

  it("uses booked_on for the date of a charge and applies the period edges", () => {
    const summary = summarise(
      [],
      [],
      PERIOD,
      [
        charge({ id: "before", bookedOn: "2025-12-31", currencyCode: "CAD", out: 100 }),
        charge({ id: "first", bookedOn: "2026-01-01", currencyCode: "CAD", out: 200 }),
        charge({ id: "last", bookedOn: "2026-03-31", currencyCode: "CAD", out: 400 }),
        charge({ id: "after", bookedOn: "2026-04-01", currencyCode: "CAD", out: 800 }),
      ],
    );
    expect(summary.totalMinor).toBe(600);
    expect(summary.itemCount).toBe(2);
    expect(summary.months).toEqual([
      { month: "2026-01", totalMinor: 200, itemCount: 1 },
      { month: "2026-02", totalMinor: 0, itemCount: 0 },
      { month: "2026-03", totalMinor: 400, itemCount: 1 },
    ]);
  });

  it("puts 'Charges without a bill' last, outside the top 10 and outside 'Everyone else'", () => {
    const bills: SpendBill[] = [];
    for (let i = 1; i <= 12; i++) {
      bills.push(
        bill({
          id: `b${i}`,
          billDate: "2026-02-10",
          amountMinor: (13 - i) * 100,
          currencyCode: "CAD",
          vendor: { id: `v${i}`, name: `Vendor ${i}` },
        }),
      );
    }
    const summary = summarise(bills, [], PERIOD, [
      charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 50 }),
    ]);
    expect(summary.vendors.map((v) => v.name)).toEqual([
      "Vendor 1",
      "Vendor 2",
      "Vendor 3",
      "Vendor 4",
      "Vendor 5",
      "Vendor 6",
      "Vendor 7",
      "Vendor 8",
      "Vendor 9",
      "Vendor 10",
      "Everyone else",
      "Charges without a bill",
    ]);
    expect(summary.vendors[10]).toMatchObject({ id: null, totalMinor: 300, itemCount: 2 });
    expect(summary.vendors[11]).toEqual({ id: null, name: "Charges without a bill", totalMinor: 50, itemCount: 1, share: 50 / 7850 });
  });

  it("shows 'Charges without a bill' on its own even with 10 or fewer vendors", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 100, currencyCode: "CAD" })],
      [],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-02-12", currencyCode: "CAD", out: 50 })],
    );
    expect(summary.vendors.map((v) => v.name)).toEqual(["Alpha Hosting", "Charges without a bill"]);
  });

  it("keeps months, categories and vendors each summing to the total, charges included", () => {
    const summary = summarise(
      [
        bill({ id: "1", billDate: "2026-01-10", amountMinor: 1234, currencyCode: "CAD", category: null }),
        bill({ id: "2", billDate: "2026-02-10", amountMinor: 5000, currencyCode: "USD", vendor: vendorB, category: catRent }),
      ],
      [rate("2026-02-10", "USD", 1.37)],
      PERIOD,
      [
        charge({ id: "t1", bookedOn: "2026-01-20", currencyCode: "CAD", out: 999 }),
        charge({ id: "t2", bookedOn: "2026-03-05", currencyCode: "CAD", out: 1501, noBillReason: "Other: fine" }),
        charge({ id: "t3", bookedOn: "2026-03-05", currencyCode: "CAD", out: 700, noBillReason: null }),
      ],
    );
    const sum = (rows: { totalMinor: number }[]) => rows.reduce((n, r) => n + r.totalMinor, 0);
    expect(summary.totalMinor).toBe(1234 + 6850 + 999 + 1501);
    expect(sum(summary.months)).toBe(summary.totalMinor);
    expect(sum(summary.categories)).toBe(summary.totalMinor);
    expect(sum(summary.vendors)).toBe(summary.totalMinor);
    expect(summary.categories.reduce((n, c) => n + c.share, 0)).toBeCloseTo(1);
    expect(summary.vendors.reduce((n, v) => n + v.share, 0)).toBeCloseTo(1);
  });
});

describe("summariseSpend grouping", () => {
  it("leaves voided bills out of every total", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2026-02-10", amountMinor: 10000, currencyCode: "CAD", status: "void" }),
      bill({ id: "2", billDate: "2026-02-10", amountMinor: 500, currencyCode: "CAD", status: "paid" }),
    ]);
    expect(summary.totalMinor).toBe(500);
    expect(summary.itemCount).toBe(1);
  });

  it("includes paid and unpaid bills", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2026-02-10", amountMinor: 1000, currencyCode: "CAD", status: "paid" }),
      bill({ id: "2", billDate: "2026-02-10", amountMinor: 2000, currencyCode: "CAD", status: "unpaid" }),
    ]);
    expect(summary.totalMinor).toBe(3000);
  });

  it("puts a bill on the last day of a month in that month and the first day of the next in the next", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2026-01-31", amountMinor: 100, currencyCode: "CAD" }),
      bill({ id: "2", billDate: "2026-02-01", amountMinor: 200, currencyCode: "CAD" }),
    ]);
    expect(summary.months).toEqual([
      { month: "2026-01", totalMinor: 100, itemCount: 1 },
      { month: "2026-02", totalMinor: 200, itemCount: 1 },
      { month: "2026-03", totalMinor: 0, itemCount: 0 },
    ]);
  });

  it("ignores bills outside the period", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2025-12-31", amountMinor: 100, currencyCode: "CAD" }),
      bill({ id: "2", billDate: "2026-03-31", amountMinor: 200, currencyCode: "CAD" }),
      bill({ id: "3", billDate: "2026-04-01", amountMinor: 400, currencyCode: "CAD" }),
    ]);
    expect(summary.totalMinor).toBe(200);
    expect(summary.itemCount).toBe(1);
  });

  it("includes zero months across the whole period", () => {
    const summary = summarise([bill({ id: "1", billDate: "2026-02-10", amountMinor: 700, currencyCode: "CAD" })]);
    expect(summary.months.map((m) => m.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(summary.months[0]).toEqual({ month: "2026-01", totalMinor: 0, itemCount: 0 });
    expect(summary.months[1]).toEqual({ month: "2026-02", totalMinor: 700, itemCount: 1 });
  });

  it("computes the average over every month in the period", () => {
    const summary = summarise([bill({ id: "1", billDate: "2026-02-10", amountMinor: 1000, currencyCode: "CAD" })]);
    expect(summary.averageMinor).toBe(333);
  });

  it("names bills without a category 'No category' and keeps shares summing to one", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2026-02-10", amountMinor: 3000, currencyCode: "CAD", category: null }),
      bill({ id: "2", billDate: "2026-02-10", amountMinor: 1000, currencyCode: "CAD", category: catRent }),
    ]);
    expect(summary.categories).toEqual([
      { id: null, name: "No category", totalMinor: 3000, itemCount: 1, share: 0.75 },
      { id: "c-rent", name: "Rent", totalMinor: 1000, itemCount: 1, share: 0.25 },
    ]);
    expect(summary.categories.reduce((n, c) => n + c.share, 0)).toBeCloseTo(1);
  });

  it("sorts vendors by amount and shows the top 10 with the rest as 'Everyone else'", () => {
    const bills: SpendBill[] = [];
    for (let i = 1; i <= 12; i++) {
      bills.push(
        bill({
          id: `b${i}`,
          billDate: "2026-02-10",
          amountMinor: (13 - i) * 100,
          currencyCode: "CAD",
          vendor: { id: `v${i}`, name: `Vendor ${i}` },
        }),
      );
    }
    const summary = summarise(bills);
    expect(summary.vendors).toHaveLength(11);
    expect(summary.vendors[0]).toMatchObject({ id: "v1", name: "Vendor 1", totalMinor: 1200 });
    expect(summary.vendors[9]).toMatchObject({ id: "v10", totalMinor: 300 });
    // Vendors 11 and 12 are 200 and 100.
    expect(summary.vendors[10]).toEqual({ id: null, name: "Everyone else", totalMinor: 300, itemCount: 2, share: 300 / 7800 });
    expect(summary.vendors.reduce((n, v) => n + v.totalMinor, 0)).toBe(summary.totalMinor);
  });

  it("does not add an 'Everyone else' row when there are 10 vendors or fewer", () => {
    const summary = summarise([bill({ id: "1", billDate: "2026-02-10", amountMinor: 100, currencyCode: "CAD" })]);
    expect(summary.vendors.map((v) => v.name)).toEqual(["Alpha Hosting"]);
  });

  it("returns zero shares and average when there is no spend", () => {
    const summary = summarise([]);
    expect(summary.totalMinor).toBe(0);
    expect(summary.averageMinor).toBe(0);
    expect(summary.categories).toEqual([]);
    expect(summary.vendors).toEqual([]);
    expect(summary.unexplained).toEqual({ count: 0, totalMinor: 0, unconvertedCount: 0 });
    expect(summary.months).toHaveLength(3);
  });
});

describe("summariseSpend projects", () => {
  const alpha = { id: "p-a", name: "Alpha" };
  const beta = { id: "p-b", name: "Beta" };
  const projectBill = (
    id: string,
    billDate: string,
    amountMinor: number,
    currencyCode: string,
    project: { id: string; name: string } | null,
  ) => bill({ id, billDate, amountMinor, currencyCode, project });

  it("adds the project rows, 'No project' and charges up to the Spend total, including foreign currency", () => {
    const summary = summarise(
      [
        projectBill("1", "2026-01-05", 10000, "CAD", alpha),
        projectBill("2", "2026-02-10", 5000, "USD", beta),
        projectBill("3", "2026-03-01", 3000, "CAD", null),
      ],
      [rate("2026-02-10", "USD", 1.4), rate("2026-02-11", "USD", 1.4)],
      PERIOD,
      [
        charge({ id: "t1", bookedOn: "2026-01-20", currencyCode: "CAD", out: 1500 }),
        charge({ id: "t2", bookedOn: "2026-02-11", currencyCode: "USD", out: 1000 }),
      ],
    );
    expect(summary.totalMinor).toBe(10000 + 7000 + 3000 + 1500 + 1400);
    expect(summary.projects.map((p) => [p.kind, p.name, p.totalMinor])).toEqual([
      ["project", "Alpha", 10000],
      ["project", "Beta", 7000],
      ["no_project", "No project", 3000],
      ["charges_without_bill", "Charges without a bill", 2900],
    ]);
    expect(summary.projects.reduce((n, p) => n + p.totalMinor, 0)).toBe(summary.totalMinor);
    expect(summary.projects.reduce((n, p) => n + p.share, 0)).toBeCloseTo(1);
  });

  it("keeps a project literally named 'No project' apart from the bills without a project", () => {
    const summary = summarise([
      projectBill("1", "2026-01-05", 1000, "CAD", { id: "p-x", name: "No project" }),
      projectBill("2", "2026-01-06", 2000, "CAD", null),
    ]);
    expect(summary.projects.map((p) => [p.kind, p.id, p.name, p.totalMinor])).toEqual([
      ["project", "p-x", "No project", 1000],
      ["no_project", null, "No project", 2000],
    ]);
  });

  it("lists every project with bills in the period, with no top-10 cut", () => {
    const bills = Array.from({ length: 12 }, (_, i) =>
      projectBill(`b${i}`, "2026-02-01", (i + 1) * 100, "CAD", { id: `p-${i}`, name: `Project ${i}` }),
    );
    const summary = summarise(bills);
    expect(summary.projects).toHaveLength(12);
    expect(summary.projects[0].name).toBe("Project 11");
    expect(summary.projects.some((p) => p.name === "Everyone else")).toBe(false);
  });

  it("sorts projects by total and reports item count and latest bill date", () => {
    const summary = summarise([
      projectBill("1", "2026-01-05", 1000, "CAD", alpha),
      projectBill("2", "2026-03-02", 1500, "CAD", alpha),
      projectBill("3", "2026-02-01", 5000, "CAD", beta),
    ]);
    expect(summary.projects.map((p) => [p.name, p.itemCount, p.latestBillDate])).toEqual([
      ["Beta", 1, "2026-02-01"],
      ["Alpha", 2, "2026-03-02"],
    ]);
  });

  it("leaves voided bills, bills outside the period and unconverted bills out of the project rows", () => {
    const summary = summarise([
      projectBill("1", "2026-01-05", 1000, "CAD", alpha),
      { ...projectBill("2", "2026-01-06", 1000, "CAD", alpha), status: "void" },
      projectBill("3", "2025-12-31", 1000, "CAD", alpha),
      projectBill("4", "2026-01-07", 1000, "EUR", beta),
    ]);
    expect(summary.projects.map((p) => [p.name, p.totalMinor])).toEqual([["Alpha", 1000]]);
    expect(summary.unconverted).toHaveLength(1);
  });

  it("has no charges row when no bank charge is counted, and none for charges left out", () => {
    const summary = summarise(
      [projectBill("1", "2026-01-05", 1000, "CAD", alpha)],
      [],
      PERIOD,
      [charge({ id: "t1", bookedOn: "2026-01-20", currencyCode: "CAD", out: 500, noBillReason: "Employee payout" })],
    );
    expect(summary.projects.map((p) => p.kind)).toEqual(["project"]);
  });
});

describe("parsePeriod", () => {
  const today = new Date("2026-12-16T12:00:00Z");

  it("defaults to the last 12 months ending this month", () => {
    expect(parsePeriod(undefined, undefined, today)).toEqual({
      from: "2026-01",
      to: "2026-12",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
  });

  it("uses the given months when they are valid", () => {
    expect(parsePeriod("2026-02", "2026-04", today)).toMatchObject({ from: "2026-02", to: "2026-04", startDate: "2026-02-01", endDate: "2026-04-30" });
  });

  it("falls back to the default for invalid input", () => {
    expect(parsePeriod("2026-13", "soon", today)).toMatchObject({ from: "2026-01", to: "2026-12" });
    expect(parsePeriod("", null, today)).toMatchObject({ from: "2026-01", to: "2026-12" });
    expect(parsePeriod("2026-1", "2026-03-01", today)).toMatchObject({ from: "2026-01", to: "2026-12" });
  });

  it("keeps a valid bound and defaults the other", () => {
    expect(parsePeriod("2026-03", undefined, today)).toMatchObject({ from: "2026-03", to: "2026-12" });
  });

  it("swaps a reversed range", () => {
    expect(parsePeriod("2026-06", "2026-02", today)).toMatchObject({ from: "2026-02", to: "2026-06" });
  });

  it("caps the range at 36 months, keeping the end month", () => {
    expect(parsePeriod("2000-01", "2026-12", today)).toMatchObject({ from: "2024-01", to: "2026-12", startDate: "2024-01-01" });
  });

  it("allows exactly 36 months", () => {
    expect(parsePeriod("2024-01", "2026-12", today)).toMatchObject({ from: "2024-01", to: "2026-12" });
  });

  it("handles leap years at the end of February", () => {
    expect(parsePeriod("2028-02", "2028-02", today)).toMatchObject({ endDate: "2028-02-29" });
  });
});
