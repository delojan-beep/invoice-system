import { describe, expect, it } from "vitest";
import { wisePreset } from "./wise";

const headers = ["TransferWise ID", "Date", "Amount", "Currency", "Description", "Payment Reference", "Payee Name", "Merchant"];

describe("wisePreset", () => {
  it("fills the mapping when the Wise headers are present", () => {
    expect(wisePreset(headers)).toEqual({
      date: "Date",
      description: "Description",
      amount: "Amount",
      currency: "Currency",
      reference: "Payment Reference",
      externalId: "TransferWise ID",
      counterparty: "Payee Name",
      dateFormat: "DD-MM-YYYY",
      decimalSeparator: ".",
      flipSign: false,
    });
  });

  it("uses the merchant as the counterparty when there is no payee column", () => {
    const preset = wisePreset(headers.filter((h) => h !== "Payee Name"));
    expect(preset?.counterparty).toBe("Merchant");
  });

  it("matches headers regardless of case, and keeps the file's own spelling", () => {
    expect(wisePreset(headers.map((h) => h.toLowerCase()))?.amount).toBe("amount");
  });

  it("returns nothing when a required header is missing", () => {
    expect(wisePreset(headers.filter((h) => h !== "TransferWise ID"))).toBeNull();
    expect(wisePreset(["Date", "Amount", "Narrative"])).toBeNull();
  });
});
