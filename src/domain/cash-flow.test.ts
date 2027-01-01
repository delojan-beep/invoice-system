import { describe, expect, it } from "vitest";
import { BANK_FEE_REASON, TRANSFER_REASON } from "./expenses";
import { EMPLOYEE_PAYOUT_REASON } from "./bank-import/payout";
import { pickAccountId, summariseCashFlow, type CashFlowInput, type CashFlowRow, type CashFlowSummary } from "./cash-flow";
import { convertMinor, type CurrencyInfo } from "./money";
import { parsePeriod, type ExchangeRate } from "./spend";

const CAD = { code: "CAD", symbol: "CA$", decimal_places: 2 };
const USD = { code: "USD", symbol: "US$", decimal_places: 2 };
const LKR = { code: "LKR", symbol: "Rs", decimal_places: 2 };
const CURRENCIES: CurrencyInfo[] = [CAD, USD, LKR];

const MAIN = { id: "acc-main", name: "Main chequing" };
const CARD = { id: "acc-card", name: "Company card" };

const PERIOD = parsePeriod("2026-01", "2026-03", new Date("2026-12-22T12:00:00Z"));

const rate = (rate_date: string, from_currency: string, value: number): ExchangeRate => ({ rate_date, from_currency, rate: value });

/** A bank row. `amount` is signed as stored: positive is money in, negative is money out. */
function row(overrides: Partial<CashFlowRow> & Pick<CashFlowRow, "id" | "bookedOn" | "amountMinor">): CashFlowRow {
  return {
    description: "Statement line",
    bankAccountId: MAIN.id,
    bankAccountName: MAIN.name,
    currencyCode: "CAD",
    noBillReason: null,
    paymentId: null,
    matchedMinor: 0,
    ...overrides,
  };
}

/** A money-out row given as a positive amount, stored negative, as the table does. */
function out(id: string, bookedOn: string, amount: number, overrides: Partial<CashFlowRow> = {}): CashFlowRow {
  return row({ id, bookedOn, amountMinor: -amount, ...overrides });
}

/** A money-in row. */
function inn(id: string, bookedOn: string, amount: number, overrides: Partial<CashFlowRow> = {}): CashFlowRow {
  return row({ id, bookedOn, amountMinor: amount, ...overrides });
}

function summarise(rows: CashFlowRow[], options: { singleAccount?: boolean; rates?: ExchangeRate[]; period?: CashFlowInput["period"] } = {}) {
  return summariseCashFlow({
    period: options.period ?? PERIOD,
    base: CAD,
    currencies: CURRENCIES,
    rates: options.rates ?? [],
    rows,
    singleAccount: options.singleAccount ?? false,
  });
}

function line(lines: { key: string; totalMinor: number; itemCount: number; share: number }[], key: string) {
  const found = lines.find((l) => l.key === key);
  if (!found) throw new Error(`no line ${key}`);
  return found;
}

/** Every invariant the page relies on, checked on any summary. */
function expectInvariants(summary: CashFlowSummary) {
  const { totals, months, outLines, inLines } = summary;
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

  expect(sum(months.map((m) => m.inMinor))).toBe(totals.inMinor);
  expect(sum(months.map((m) => m.outMinor))).toBe(totals.outMinor);
  expect(sum(outLines.map((l) => l.totalMinor))).toBe(totals.outMinor);
  expect(sum(inLines.map((l) => l.totalMinor))).toBe(totals.inMinor);
  expect(totals.differenceMinor).toBe(totals.inMinor - totals.outMinor);
  for (const m of months) expect(m.differenceMinor).toBe(m.inMinor - m.outMinor);
}

describe("summariseCashFlow: money out, all accounts", () => {
  it("counts a fully matched charge as paid bills", () => {
    const summary = summarise([out("a", "2026-02-05", 10000, { matchedMinor: 10000 })]);
    expect(line(summary.outLines, "paid_bills")).toMatchObject({ totalMinor: 10000, itemCount: 1 });
    expect(summary.totals.outMinor).toBe(10000);
    expectInvariants(summary);
  });

  it("counts bank fees, other charges and employee payouts on their own lines", () => {
    const summary = summarise([
      out("fee", "2026-02-05", 2500, { noBillReason: BANK_FEE_REASON }),
      out("other", "2026-02-06", 4000, { noBillReason: "Other: card replacement" }),
      out("pay-reason", "2026-02-07", 30000, { noBillReason: EMPLOYEE_PAYOUT_REASON }),
      out("pay-wise", "2026-02-08", 20000, { paymentId: "pay-1" }),
    ]);
    expect(line(summary.outLines, "bank_fees")).toMatchObject({ totalMinor: 2500, itemCount: 1 });
    expect(line(summary.outLines, "other")).toMatchObject({ totalMinor: 4000, itemCount: 1 });
    expect(line(summary.outLines, "employee_payouts")).toMatchObject({ totalMinor: 50000, itemCount: 2 });
    expect(summary.totals.outMinor).toBe(56500);
    expectInvariants(summary);
  });

  it("counts a charge with no bill and no reason as not explained yet, and it is part of money out", () => {
    const summary = summarise([out("u", "2026-02-05", 7500)]);
    expect(line(summary.outLines, "not_explained")).toMatchObject({ totalMinor: 7500, itemCount: 1 });
    expect(summary.totals.outMinor).toBe(7500);
    expectInvariants(summary);
  });

  it("leaves transfers between own accounts out of every figure", () => {
    const summary = summarise([out("t", "2026-02-05", 100000, { noBillReason: TRANSFER_REASON })]);
    expect(summary.totals.outMinor).toBe(0);
    expect(summary.outLines.map((l) => l.key)).not.toContain("transfers_out");
    expect(summary.months.find((m) => m.month === "2026-02")?.rowCount).toBe(0);
    expectInvariants(summary);
  });

  it("splits a part-matched charge into matched (paid bills) and remainder (not explained), with foreign rounding exact", () => {
    // USD 333.33 with USD 100.01 matched at a rate that does not divide evenly.
    const rates = [rate("2026-02-10", "USD", 1.3579)];
    const whole = convertMinor(33333, USD, CAD, { USD: 1.3579, CAD: 1 });
    const remainder = convertMinor(23332, USD, CAD, { USD: 1.3579, CAD: 1 });
    if (whole === null || remainder === null) throw new Error("expected rates");

    const summary = summarise([out("p", "2026-02-10", 33333, { currencyCode: "USD", matchedMinor: 10001 })], { rates });
    const paid = line(summary.outLines, "paid_bills");
    const notExplained = line(summary.outLines, "not_explained");
    expect(notExplained.totalMinor).toBe(remainder);
    expect(paid.totalMinor).toBe(whole - remainder);
    expect(paid.totalMinor + notExplained.totalMinor).toBe(whole);
    expect(summary.totals.outMinor).toBe(whole);
    expect(paid.itemCount).toBe(1);
    expect(notExplained.itemCount).toBe(1);
    expect(summary.months.find((m) => m.month === "2026-02")?.rowCount).toBe(1);
    expectInvariants(summary);
  });

  it("uses the rate for the booking date, and says so when it had to use a nearby one", () => {
    const rates = [rate("2026-02-01", "USD", 1.35)];
    const summary = summarise([out("n", "2026-02-10", 100000, { currencyCode: "USD" })], { rates });
    expect(summary.totals.outMinor).toBe(135000);
    expect(summary.approximateCount).toBe(1);
  });

  it("does not count an exact-date rate as approximate", () => {
    const rates = [rate("2026-02-10", "USD", 1.35)];
    const summary = summarise([out("n", "2026-02-10", 100000, { currencyCode: "USD" })], { rates });
    expect(summary.approximateCount).toBe(0);
  });
});

describe("summariseCashFlow: money in", () => {
  it("counts incoming payments as payments received", () => {
    const summary = summarise([inn("i", "2026-02-05", 150000)]);
    expect(line(summary.inLines, "payments_received")).toMatchObject({ totalMinor: 150000, itemCount: 1, share: 1 });
    expect(summary.totals.inMinor).toBe(150000);
    expectInvariants(summary);
  });

  it("leaves a transfer in out of the figures across all accounts, but keeps it in the money in list", () => {
    const summary = summarise([inn("ti", "2026-02-05", 80000, { noBillReason: TRANSFER_REASON })]);
    expect(summary.totals.inMinor).toBe(0);
    expect(summary.moneyIn).toEqual([
      expect.objectContaining({ id: "ti", amountMinor: 80000, isTransfer: true, currencyCode: "CAD" }),
    ]);
    expectInvariants(summary);
  });

  it("lists money in newest first, with the original amount and currency", () => {
    const rates = [rate("2026-02-12", "USD", 1.4)];
    const summary = summarise(
      [inn("old", "2026-02-01", 100), inn("new", "2026-02-20", 200, { currencyCode: "USD" }), inn("mid", "2026-02-10", 300)],
      { rates },
    );
    expect(summary.moneyIn.map((m) => m.id)).toEqual(["new", "mid", "old"]);
    expect(summary.moneyIn[0]).toMatchObject({ amountMinor: 200, currencyCode: "USD", isTransfer: false });
  });
});

describe("summariseCashFlow: one account selected", () => {
  it("shows a transfer out on its own line and count, because the money left that account", () => {
    const summary = summarise([out("t", "2026-02-05", 100000, { noBillReason: TRANSFER_REASON })], { singleAccount: true });
    expect(line(summary.outLines, "transfers_out")).toMatchObject({ totalMinor: 100000, itemCount: 1, share: 1 });
    expect(summary.totals.outMinor).toBe(100000);
    expectInvariants(summary);
  });

  it("shows a transfer in on its own line and count, because the money entered that account", () => {
    const summary = summarise([inn("t", "2026-02-05", 100000, { noBillReason: TRANSFER_REASON })], { singleAccount: true });
    expect(line(summary.inLines, "transfers_in")).toMatchObject({ totalMinor: 100000, itemCount: 1 });
    expect(summary.totals.inMinor).toBe(100000);
    expectInvariants(summary);
  });

  it("only includes the transfer lines when one account is selected", () => {
    const all = summarise([]);
    const one = summarise([], { singleAccount: true });
    expect(all.outLines.map((l) => l.key)).not.toContain("transfers_out");
    expect(all.inLines.map((l) => l.key)).not.toContain("transfers_in");
    expect(one.outLines.map((l) => l.key)).toContain("transfers_out");
    expect(one.inLines.map((l) => l.key)).toContain("transfers_in");
  });
});

describe("summariseCashFlow: transfers across accounts", () => {
  const pair = [
    out("from", "2026-02-10", 100000, { noBillReason: TRANSFER_REASON, bankAccountId: MAIN.id, bankAccountName: MAIN.name }),
    inn("to", "2026-02-10", 100000, { noBillReason: TRANSFER_REASON, bankAccountId: CARD.id, bankAccountName: CARD.name }),
  ];

  it("nets a transfer pair across two accounts to nothing when all accounts are shown", () => {
    const summary = summarise(pair);
    expect(summary.totals).toEqual({ inMinor: 0, outMinor: 0, differenceMinor: 0 });
    expectInvariants(summary);
  });

  it("shows the money out side on the sending account", () => {
    const summary = summarise(
      pair.filter((r) => r.bankAccountId === MAIN.id),
      { singleAccount: true },
    );
    expect(summary.totals).toEqual({ inMinor: 0, outMinor: 100000, differenceMinor: -100000 });
    expectInvariants(summary);
  });

  it("shows the money in side on the receiving account", () => {
    const summary = summarise(
      pair.filter((r) => r.bankAccountId === CARD.id),
      { singleAccount: true },
    );
    expect(summary.totals).toEqual({ inMinor: 100000, outMinor: 0, differenceMinor: 100000 });
    expectInvariants(summary);
  });

  it("treats paying off a company card from the bank account as a transfer on both sides", () => {
    // The bank pays 800.00 towards the card, and the card statement shows the same payment arriving.
    const payoff = [
      out("bank-pay", "2026-03-02", 80000, { noBillReason: TRANSFER_REASON, bankAccountId: MAIN.id }),
      inn("card-pay", "2026-03-02", 80000, { noBillReason: TRANSFER_REASON, bankAccountId: CARD.id, bankAccountName: CARD.name }),
      out("card-buy", "2026-03-03", 5000, { bankAccountId: CARD.id, bankAccountName: CARD.name, noBillReason: BANK_FEE_REASON }),
    ];
    const everything = summarise(payoff);
    expect(everything.totals).toEqual({ inMinor: 0, outMinor: 5000, differenceMinor: -5000 });

    const bankOnly = summarise(
      payoff.filter((r) => r.bankAccountId === MAIN.id),
      { singleAccount: true },
    );
    expect(line(bankOnly.outLines, "transfers_out").totalMinor).toBe(80000);
    expect(bankOnly.totals.outMinor).toBe(80000);
  });
});

describe("summariseCashFlow: months, periods and currencies", () => {
  it("includes every month of the period, empty ones too", () => {
    const summary = summarise([inn("feb", "2026-02-05", 1000)]);
    expect(summary.months.map((m) => m.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(summary.months[0]).toMatchObject({ inMinor: 0, outMinor: 0, differenceMinor: 0, rowCount: 0 });
    expect(summary.months[1]).toMatchObject({ inMinor: 1000, rowCount: 1 });
    expectInvariants(summary);
  });

  it("ignores rows outside the period, including the day before and the day after", () => {
    const summary = summarise([
      inn("before", "2025-12-31", 1000),
      inn("first", "2026-01-01", 2000),
      inn("last", "2026-03-31", 3000),
      inn("after", "2026-04-01", 4000),
    ]);
    expect(summary.totals.inMinor).toBe(5000);
    expect(summary.moneyIn.map((m) => m.id)).toEqual(["last", "first"]);
    expectInvariants(summary);
  });

  it("leaves a row with a currency that has no rate out of the totals and lists it separately with its direction", () => {
    const summary = summarise([
      inn("lkr-in", "2026-02-05", 500000, { currencyCode: "LKR" }),
      out("lkr-out", "2026-02-06", 200000, { currencyCode: "LKR" }),
      out("cad", "2026-02-07", 1000),
    ]);
    expect(summary.totals).toEqual({ inMinor: 0, outMinor: 1000, differenceMinor: -1000 });
    expect(summary.unconverted).toEqual([
      expect.objectContaining({ id: "lkr-out", direction: "out", amountMinor: -200000, currencyCode: "LKR" }),
      expect.objectContaining({ id: "lkr-in", direction: "in", amountMinor: 500000, currencyCode: "LKR" }),
    ]);
    // Still shown in the money in list, with the original amount.
    expect(summary.moneyIn.find((m) => m.id === "lkr-in")).toMatchObject({ amountMinor: 500000, currencyCode: "LKR" });
    expectInvariants(summary);
  });

  it("does not list transfers left out of all accounts as unconverted", () => {
    const summary = summarise([out("t", "2026-02-05", 1000, { noBillReason: TRANSFER_REASON, currencyCode: "LKR" })]);
    expect(summary.unconverted).toEqual([]);
  });

  it("lists a transfer in a currency with no rate as unconverted when one account is shown", () => {
    const summary = summarise([inn("t", "2026-02-05", 1000, { noBillReason: TRANSFER_REASON, currencyCode: "LKR" })], {
      singleAccount: true,
    });
    expect(summary.unconverted).toEqual([expect.objectContaining({ id: "t", direction: "in" })]);
    expect(summary.totals.inMinor).toBe(0);
  });

  it("shows a negative difference when money out is more than money in", () => {
    const summary = summarise([inn("i", "2026-02-05", 1000), out("o", "2026-02-06", 3000)]);
    expect(summary.totals.differenceMinor).toBe(-2000);
    expect(summary.months[1].differenceMinor).toBe(-2000);
    expectInvariants(summary);
  });

  it("shows zero figures for a period with no rows", () => {
    const summary = summarise([]);
    expect(summary.totals).toEqual({ inMinor: 0, outMinor: 0, differenceMinor: 0 });
    expect(summary.months).toHaveLength(3);
    expect(summary.outLines.every((l) => l.share === 0)).toBe(true);
    expectInvariants(summary);
  });
});

describe("summariseCashFlow: invariants on a mixed set", () => {
  const mixed = [
    inn("i1", "2026-01-03", 120000),
    inn("i2", "2026-01-09", 45000, { currencyCode: "USD" }),
    inn("t-in", "2026-01-15", 30000, { noBillReason: TRANSFER_REASON, bankAccountId: CARD.id }),
    out("o1", "2026-01-04", 9000, { matchedMinor: 9000 }),
    out("o2", "2026-02-04", 33333, { currencyCode: "USD", matchedMinor: 10001 }),
    out("o3", "2026-02-11", 2500, { noBillReason: BANK_FEE_REASON }),
    out("o4", "2026-02-12", 7000, { noBillReason: EMPLOYEE_PAYOUT_REASON }),
    out("o5", "2026-03-01", 6000, { noBillReason: "Other: gift" }),
    out("t-out", "2026-03-02", 30000, { noBillReason: TRANSFER_REASON }),
    out("o6", "2026-03-09", 4000),
    out("lkr", "2026-03-10", 90000, { currencyCode: "LKR" }),
  ];
  const rates = [rate("2026-01-09", "USD", 1.37), rate("2026-02-04", "USD", 1.36)];

  it("keeps months, breakdown lines and totals in agreement, all accounts", () => {
    expectInvariants(summarise(mixed, { rates }));
  });

  it("keeps months, breakdown lines and totals in agreement, one account", () => {
    expectInvariants(summarise(mixed, { rates, singleAccount: true }));
  });

  it("gives breakdown shares that add up to one for each direction that has money", () => {
    const summary = summarise(mixed, { rates });
    const outShare = summary.outLines.reduce((sum, l) => sum + l.share, 0);
    const inShare = summary.inLines.reduce((sum, l) => sum + l.share, 0);
    expect(outShare).toBeCloseTo(1, 10);
    expect(inShare).toBeCloseTo(1, 10);
  });
});

describe("pickAccountId", () => {
  const ids = ["6c0d1a2e-1111-4a2b-8c3d-000000000001"];

  it("accepts a known account id", () => {
    expect(pickAccountId(ids[0], ids)).toBe(ids[0]);
  });

  it("ignores an unknown, malformed or missing id", () => {
    expect(pickAccountId("6c0d1a2e-2222-4a2b-8c3d-000000000002", ids)).toBeNull();
    expect(pickAccountId("not-a-uuid", ids)).toBeNull();
    expect(pickAccountId("", ids)).toBeNull();
    expect(pickAccountId(null, ids)).toBeNull();
  });
});
