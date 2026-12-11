import { describe, expect, it } from "vitest";
import { findPayoutPayment } from "./payout";
import type { NormalisedRow } from "./types";

const transfers = [{ paymentId: "pay-1", wiseTransferId: "TRW-123456789" }];

function row(over: Partial<NormalisedRow>): NormalisedRow {
  return {
    source: "csv",
    rowNumber: 1,
    bookedOn: "2026-11-03",
    description: "Transfer to employee",
    counterparty: null,
    reference: null,
    externalId: null,
    amountMinor: -50000,
    currencyCode: "CAD",
    ...over,
  };
}

describe("findPayoutPayment", () => {
  it("matches the transfer ID in the external ID, comparing digits only", () => {
    expect(findPayoutPayment(row({ externalId: "123456789" }), transfers)).toBe("pay-1");
  });

  it("matches the transfer ID inside the reference", () => {
    expect(findPayoutPayment(row({ reference: "Payout 123-456-789" }), transfers)).toBe("pay-1");
  });

  it("never flags money in", () => {
    expect(findPayoutPayment(row({ externalId: "123456789", amountMinor: 50000 }), transfers)).toBeNull();
  });

  it("ignores very short IDs, which can match by chance", () => {
    expect(findPayoutPayment(row({ reference: "ref 12345" }), [{ paymentId: "p", wiseTransferId: "12345" }])).toBeNull();
  });

  it("returns null when no transfer ID appears", () => {
    expect(findPayoutPayment(row({ reference: "Invoice 999999" }), transfers)).toBeNull();
  });
});
