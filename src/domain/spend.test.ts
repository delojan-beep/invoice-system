import { describe, expect, it } from "vitest";
import { parsePeriod, pickRate, summariseSpend, type ExchangeRate, type SpendBill } from "./spend";

const CAD = { code: "CAD", symbol: "CA$", decimal_places: 2 };
const USD = { code: "USD", symbol: "US$", decimal_places: 2 };
const LKR = { code: "LKR", symbol: "Rs", decimal_places: 2 };
const JPY = { code: "JPY", symbol: "¥", decimal_places: 0 };
const CURRENCIES = [CAD, USD, LKR, JPY];

const rate = (rate_date: string, from_currency: string, value: number): ExchangeRate => ({ rate_date, from_currency, rate: value });

const vendorA = { id: "v-a", name: "Alpha Hosting" };
const vendorB = { id: "v-b", name: "Beta Office" };
const catRent = { id: "c-rent", name: "Rent" };

function bill(overrides: Partial<SpendBill> & Pick<SpendBill, "id" | "billDate" | "amountMinor" | "currencyCode">): SpendBill {
  return { status: "unpaid", vendor: vendorA, category: catRent, ...overrides };
}

const PERIOD = parsePeriod("2026-01", "2026-03", new Date("2026-12-16T12:00:00Z"));

function summarise(bills: SpendBill[], rates: ExchangeRate[] = [], period = PERIOD) {
  return summariseSpend({ period, base: CAD, currencies: CURRENCIES, rates, bills });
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

describe("summariseSpend conversion", () => {
  it("converts 2-decimal LKR bills with the rate on their date", () => {
    const summary = summarise(
      [bill({ id: "1", billDate: "2026-02-10", amountMinor: 25000000, currencyCode: "LKR" })],
      [rate("2026-02-10", "LKR", 0.005)],
    );
    // Rs 250,000.00 at 0.005 CAD per LKR is CA$ 1,250.00.
    expect(summary.totalMinor).toBe(125000);
    expect(summary.billCount).toBe(1);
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
    expect(summary.billCount).toBe(1);
    expect(summary.categories.reduce((n, c) => n + c.billCount, 0)).toBe(1);
    expect(summary.vendors.map((v) => v.name)).toEqual(["Alpha Hosting"]);
    expect(summary.unconverted).toEqual([
      { id: "2", billDate: "2026-02-11", vendorName: "Beta Office", amountMinor: 99900, currencyCode: "LKR" },
    ]);
  });
});

describe("summariseSpend grouping", () => {
  it("leaves voided bills out of every total", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2026-02-10", amountMinor: 10000, currencyCode: "CAD", status: "void" }),
      bill({ id: "2", billDate: "2026-02-10", amountMinor: 500, currencyCode: "CAD", status: "paid" }),
    ]);
    expect(summary.totalMinor).toBe(500);
    expect(summary.billCount).toBe(1);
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
      { month: "2026-01", totalMinor: 100, billCount: 1 },
      { month: "2026-02", totalMinor: 200, billCount: 1 },
      { month: "2026-03", totalMinor: 0, billCount: 0 },
    ]);
  });

  it("ignores bills outside the period", () => {
    const summary = summarise([
      bill({ id: "1", billDate: "2025-12-31", amountMinor: 100, currencyCode: "CAD" }),
      bill({ id: "2", billDate: "2026-03-31", amountMinor: 200, currencyCode: "CAD" }),
      bill({ id: "3", billDate: "2026-04-01", amountMinor: 400, currencyCode: "CAD" }),
    ]);
    expect(summary.totalMinor).toBe(200);
    expect(summary.billCount).toBe(1);
  });

  it("includes zero months across the whole period", () => {
    const summary = summarise([bill({ id: "1", billDate: "2026-02-10", amountMinor: 700, currencyCode: "CAD" })]);
    expect(summary.months.map((m) => m.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(summary.months[0]).toEqual({ month: "2026-01", totalMinor: 0, billCount: 0 });
    expect(summary.months[1]).toEqual({ month: "2026-02", totalMinor: 700, billCount: 1 });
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
      { id: null, name: "No category", totalMinor: 3000, billCount: 1, share: 0.75 },
      { id: "c-rent", name: "Rent", totalMinor: 1000, billCount: 1, share: 0.25 },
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
    expect(summary.vendors[10]).toEqual({ id: null, name: "Everyone else", totalMinor: 300, billCount: 2, share: 300 / 7800 });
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
    expect(summary.months).toHaveLength(3);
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
