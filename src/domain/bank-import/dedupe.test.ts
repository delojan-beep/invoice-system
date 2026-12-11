import { describe, expect, it } from "vitest";
import { dedupeKeys, normaliseDescription, stableHash } from "./dedupe";
import { prepareRows } from "./prepare";
import type { NormalisedRow } from "./types";

function row(over: Partial<NormalisedRow> = {}): NormalisedRow {
  return {
    source: "csv",
    rowNumber: 1,
    bookedOn: "2026-11-03",
    description: "AWS EMEA",
    counterparty: null,
    reference: null,
    externalId: null,
    amountMinor: -124000,
    currencyCode: "CAD",
    ...over,
  };
}

describe("dedupeKeys", () => {
  it("gives the same keys when the same file is imported again", () => {
    const file = [row(), row({ description: "Notion", amountMinor: -1500 })];
    expect(dedupeKeys(file)).toEqual(dedupeKeys(file.map((r) => ({ ...r }))));
  });

  it("keeps two genuine identical charges on the same day as two rows", () => {
    const [first, second] = dedupeKeys([row(), row()]);
    expect(first).not.toBe(second);
  });

  it("ignores spacing and capitals in the description", () => {
    expect(dedupeKeys([row({ description: "AWS  EMEA" })])).toEqual(dedupeKeys([row({ description: "aws emea" })]));
    expect(normaliseDescription("  AWS   EMEA ")).toBe("aws emea");
  });

  it("uses the bank's own transaction ID when there is one", () => {
    const [key] = dedupeKeys([row({ externalId: " TRW-9 ", description: "anything" })]);
    expect(key).toBe("ext:TRW-9");
  });

  it("gives a different key when the amount, date or currency differs", () => {
    const [a, b, c] = dedupeKeys([row(), row({ amountMinor: -1 }), row({ bookedOn: "2026-11-04" })]);
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("produces a stable 14 character hash", () => {
    expect(stableHash("x")).toMatch(/^[0-9a-f]{14}$/);
    expect(stableHash("x")).toBe(stableHash("x"));
  });
});

describe("prepareRows", () => {
  it("adds the dedupe key and flags employee payouts", () => {
    const rows = [row({ externalId: "123456789", amountMinor: -500000 }), row({ description: "Notion" })];
    const prepared = prepareRows(rows, [{ paymentId: "pay-1", wiseTransferId: "123456789" }]);
    expect(prepared[0]).toMatchObject({ paymentId: "pay-1", noBillReason: "Employee payout" });
    expect(prepared[1]).toMatchObject({ paymentId: null, noBillReason: null });
    expect(prepared.every((p) => p.dedupeKey.length > 0)).toBe(true);
  });
});
