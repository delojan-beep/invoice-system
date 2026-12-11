import { describe, expect, it } from "vitest";
import { amountMatch, daysBetween, suggestBills, type MatchBill, type MatchCharge, type MatchContext } from "./matching";

const ctx: MatchContext = {
  currencies: { CAD: 2, LKR: 2 },
  // 1 LKR = 0.0045 CAD on the charge date; CAD is the base currency.
  rates: { CAD: 1, LKR: 0.0045 },
};

const aws: MatchCharge = {
  id: "charge-1",
  bookedOn: "2026-11-03",
  description: "AWS EMEA",
  counterparty: null,
  currencyCode: "CAD",
  remainingMinor: 124000,
};

function bill(over: Partial<MatchBill> & { id: string }): MatchBill {
  return {
    vendorName: "Unknown vendor",
    aliases: [],
    billDate: "2026-11-02",
    dueDate: null,
    currencyCode: "CAD",
    remainingMinor: 124000,
    ...over,
  };
}

describe("daysBetween", () => {
  it("counts whole days in either direction", () => {
    expect(daysBetween("2026-11-03", "2026-11-02")).toBe(1);
    expect(daysBetween("2026-11-02", "2026-11-03")).toBe(1);
    expect(daysBetween("2026-10-27", "2026-11-03")).toBe(7);
  });
});

describe("suggestBills: same currency", () => {
  it("suggests a bill with the same amount, one day apart, whose vendor is in the description", () => {
    const [top] = suggestBills(aws, [bill({ id: "b1", vendorName: "AWS" })], ctx);
    expect(top.billId).toBe("b1");
    expect(top.reason).toBe("Same amount · 1 day apart · 'AWS' in description");
  });

  it("scores a same-day bill above one a day further away", () => {
    const suggestions = suggestBills(
      aws,
      [bill({ id: "later", billDate: "2026-11-02" }), bill({ id: "same", billDate: "2026-11-03" })],
      ctx,
    );
    expect(suggestions.map((s) => s.billId)).toEqual(["same", "later"]);
    expect(suggestions[0].reason).toBe("Same amount · Same day");
  });

  it("does not suggest a bill whose amount differs", () => {
    expect(suggestBills(aws, [bill({ id: "b", remainingMinor: 123999 })], ctx)).toEqual([]);
  });

  it("ignores bills with nothing left to pay", () => {
    expect(suggestBills(aws, [bill({ id: "b", remainingMinor: 0 })], ctx)).toEqual([]);
  });

  it("uses the due date when it is closer than the bill date", () => {
    const [top] = suggestBills(aws, [bill({ id: "b", billDate: "2026-10-20", dueDate: "2026-11-06" })], ctx);
    expect(top.reason).toBe("Same amount · 3 days apart");
  });

  it("does not suggest a bill with no date within 7 days", () => {
    expect(suggestBills(aws, [bill({ id: "b", billDate: "2026-11-12" })], ctx)).toEqual([]);
    expect(suggestBills(aws, [bill({ id: "b", billDate: "2026-10-27" })], ctx)).toHaveLength(1);
  });

  it("matches an alias in the counterparty", () => {
    const charge = { ...aws, description: "CARD 1234", counterparty: "AMZN WEB SVCS" };
    const [top] = suggestBills(charge, [bill({ id: "b", vendorName: "Amazon Web Services", aliases: ["AMZN WEB"] })], ctx);
    expect(top.reason).toBe("Same amount · 1 day apart · 'AMZN WEB' in counterparty");
  });

  it("matches the vendor name regardless of case", () => {
    const [top] = suggestBills(aws, [bill({ id: "b", vendorName: "aws" })], ctx);
    expect(top.reasons).toContain("'aws' in description");
  });

  it("returns the top three, best first", () => {
    const suggestions = suggestBills(
      aws,
      [
        bill({ id: "plain-7", billDate: "2026-10-27" }), // score 59
        bill({ id: "plain-same", billDate: "2026-11-03" }), // score 80
        bill({ id: "vendor-1", billDate: "2026-11-02", vendorName: "AWS" }), // score 97
        bill({ id: "due-3", billDate: "2026-10-20", dueDate: "2026-11-06" }), // score 71
        bill({ id: "plain-1", billDate: "2026-11-02" }), // score 77
      ],
      ctx,
    );
    expect(suggestions.map((s) => s.billId)).toEqual(["vendor-1", "plain-same", "plain-1"]);
  });
});

describe("suggestBills: different currency", () => {
  const lkrCharge: MatchCharge = { ...aws, description: "Office rent", currencyCode: "LKR", remainingMinor: 100000000 };
  // LKR 1,000,000.00 is CAD 4,500.00 on the charge date.

  it("suggests a bill within 3% of the converted charge, and says so", () => {
    const [top] = suggestBills(lkrCharge, [bill({ id: "rent", billDate: "2026-11-03", remainingMinor: 460000 })], ctx);
    expect(top.reasons).toEqual(["Within 3% after conversion", "Same day"]);
  });

  it("does not suggest a bill outside 3%", () => {
    expect(suggestBills(lkrCharge, [bill({ id: "rent", remainingMinor: 500000 })], ctx)).toEqual([]);
  });

  it("does not suggest anything when there is no rate for the charge date", () => {
    expect(suggestBills(lkrCharge, [bill({ id: "rent", remainingMinor: 460000 })], { ...ctx, rates: { CAD: 1 } })).toEqual([]);
  });
});

describe("amountMatch (used to check a manual match)", () => {
  const lkr: MatchCharge = { ...aws, currencyCode: "LKR", remainingMinor: 100000000 };

  it("accepts a different currency within 3% and says it is converted", () => {
    expect(amountMatch(lkr, bill({ id: "b", remainingMinor: 460000 }), ctx)).toEqual({ kind: "converted" });
  });

  it("refuses a different currency outside 3%", () => {
    expect(amountMatch(lkr, bill({ id: "b", remainingMinor: 500000 }), ctx)).toBeNull();
  });

  it("refuses a different currency when there is no rate for the charge date", () => {
    expect(amountMatch(lkr, bill({ id: "b", remainingMinor: 460000 }), { ...ctx, rates: { CAD: 1 } })).toBeNull();
  });

  it("refuses the same currency unless the amounts are equal", () => {
    expect(amountMatch(aws, bill({ id: "b", remainingMinor: 123999 }), ctx)).toBeNull();
    expect(amountMatch(aws, bill({ id: "b", remainingMinor: 124000 }), ctx)).toEqual({ kind: "exact" });
  });
});
