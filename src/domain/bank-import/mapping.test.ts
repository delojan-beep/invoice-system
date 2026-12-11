import { describe, expect, it } from "vitest";
import { mapRows, mappingProblems, parseBankDate, parseSignedMinor, type ColumnMapping } from "./mapping";

const ctx = { defaultCurrency: "CAD", currencies: { CAD: 2, LKR: 2 } };

const signed: ColumnMapping = {
  date: "Date",
  description: "Description",
  amount: "Amount",
  dateFormat: "YYYY-MM-DD",
  decimalSeparator: ".",
  flipSign: false,
};

describe("mapRows: one signed amount column", () => {
  it("reads signed amounts, with thousand separators and the account currency", () => {
    const table = {
      headers: ["Date", "Description", "Amount"],
      rows: [
        ["2026-11-03", "AWS EMEA", "-1,240.00"],
        ["2026-11-04", "Refund", "15.5"],
      ],
    };
    const result = mapRows(table, signed, ctx);
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        source: "csv",
        rowNumber: 1,
        bookedOn: "2026-11-03",
        description: "AWS EMEA",
        counterparty: null,
        reference: null,
        externalId: null,
        amountMinor: -124000,
        currencyCode: "CAD",
      },
      expect.objectContaining({ rowNumber: 2, amountMinor: 1550, description: "Refund" }),
    ]);
  });

  it("flips the sign when asked", () => {
    const table = { headers: ["Date", "Description", "Amount"], rows: [["2026-11-03", "Fee", "-12.00"]] };
    expect(mapRows(table, { ...signed, flipSign: true }, ctx).rows[0].amountMinor).toBe(1200);
  });

  it("reads a currency column and uses the account currency when it is absent", () => {
    const table = {
      headers: ["Date", "Description", "Amount", "Currency"],
      rows: [["2026-11-03", "Hotel", "-100", "lkr"]],
    };
    const mapped = mapRows(table, { ...signed, currency: "Currency" }, ctx);
    expect(mapped.rows[0].currencyCode).toBe("LKR");
  });

  it("uses the reference, external ID and counterparty columns when they are chosen", () => {
    const table = {
      headers: ["Date", "Description", "Amount", "Ref", "ID", "Payee"],
      rows: [["2026-11-03", "Transfer", "-50", "INV-9", "T-77", "Nimal"]],
    };
    const row = mapRows(table, { ...signed, reference: "Ref", externalId: "ID", counterparty: "Payee" }, ctx).rows[0];
    expect(row).toMatchObject({ reference: "INV-9", externalId: "T-77", counterparty: "Nimal" });
  });

  it("falls back to the counterparty, then the reference, when the description is empty", () => {
    const table = { headers: ["Date", "Description", "Amount"], rows: [["2026-11-03", "", "-5"]] };
    expect(mapRows(table, signed, ctx).rows[0].description).toBe("(no description)");
  });
});

describe("mapRows: money-out and money-in columns", () => {
  it("makes money-out negative and money-in positive, with a decimal comma", () => {
    const table = {
      headers: ["Date", "Details", "Out", "In"],
      rows: [
        ["03/11/2026", "Rent", "1200,50", ""],
        ["04/11/2026", "Client", "", "300,00"],
      ],
    };
    const mapping: ColumnMapping = {
      date: "Date",
      description: "Details",
      moneyOut: "Out",
      moneyIn: "In",
      dateFormat: "DD/MM/YYYY",
      decimalSeparator: ",",
      flipSign: false,
    };
    const result = mapRows(table, mapping, ctx);
    expect(result.errors).toEqual([]);
    expect(result.rows.map((r) => [r.bookedOn, r.amountMinor])).toEqual([
      ["2026-11-03", -120050],
      ["2026-11-04", 30000],
    ]);
  });
});

describe("parseBankDate", () => {
  it.each([
    ["2026-11-03", "YYYY-MM-DD", "2026-11-03"],
    ["03/11/2026", "DD/MM/YYYY", "2026-11-03"],
    ["11/03/2026", "MM/DD/YYYY", "2026-11-03"],
    ["03-11-2026", "DD-MM-YYYY", "2026-11-03"],
    ["03.11.2026", "DD.MM.YYYY", "2026-11-03"],
    ["2026-11-03 10:15:00", "YYYY-MM-DD", "2026-11-03"],
    ["03/11/2026", "MM/DD/YYYY", "2026-03-11"],
  ] as const)("reads %s as %s", (raw, format, expected) => {
    expect(parseBankDate(raw, format)).toBe(expected);
  });

  it("rejects dates that do not exist or do not match the format", () => {
    expect(parseBankDate("31/02/2026", "DD/MM/YYYY")).toBeNull();
    expect(parseBankDate("2026-11-03", "DD/MM/YYYY")).toBeNull();
    expect(parseBankDate("not a date", "YYYY-MM-DD")).toBeNull();
  });
});

describe("parseSignedMinor", () => {
  it("reads dot and comma decimal separators, with thousand separators removed", () => {
    expect(parseSignedMinor("1,234.50", ".", 2)).toEqual({ minor: 123450 });
    expect(parseSignedMinor("1.234,50", ",", 2)).toEqual({ minor: 123450 });
    expect(parseSignedMinor("1 234,5", ",", 2)).toEqual({ minor: 123450 });
  });

  it("reads brackets and a unicode minus as negative", () => {
    expect(parseSignedMinor("(12.00)", ".", 2)).toEqual({ minor: -1200 });
    expect(parseSignedMinor("\u22125.00", ".", 2)).toEqual({ minor: -500 });
  });

  it("reports text it cannot read", () => {
    expect(parseSignedMinor("", ".", 2)).toEqual({ error: "The amount is empty" });
    expect(parseSignedMinor("abc", ".", 2)).toEqual({ error: '"abc" is not an amount' });
    expect(parseSignedMinor("12.345", ".", 2)).toEqual({ error: '"12.345" has more decimal places than this currency uses' });
  });
});

describe("mapRows: row errors", () => {
  it("reports each bad row by number and keeps the good ones", () => {
    const table = {
      headers: ["Date", "Description", "Amount", "Currency"],
      rows: [
        ["2026-13-01", "Bad date", "-1", "CAD"],
        ["2026-11-03", "Unknown currency", "-1", "XYZ"],
        ["2026-11-03", "No amount", "", "CAD"],
        ["2026-11-03", "Zero", "0.00", "CAD"],
        ["2026-11-03", "Fine", "-2.00", "CAD"],
      ],
    };
    const result = mapRows(table, { ...signed, currency: "Currency" }, ctx);
    expect(result.errors.map((e) => e.row)).toEqual([1, 2, 3, 4]);
    expect(result.errors[1].reason).toContain("XYZ");
    expect(result.errors[3].reason).toBe("The amount is zero");
    expect(result.rows.map((r) => r.description)).toEqual(["Fine"]);
  });
});

describe("mappingProblems", () => {
  it("is empty when the mapping can be used", () => {
    expect(mappingProblems(["Date", "Description", "Amount"], signed, ctx)).toEqual([]);
  });

  it("names a column that is not in the file", () => {
    expect(mappingProblems(["Date", "Narrative", "Amount"], signed, ctx)).toEqual([
      'The description column "Description" is not in this file.',
    ]);
  });

  it("rejects a mapping with both an amount column and a money-out/in pair, or with no amount at all", () => {
    const headers = ["Date", "Description", "Amount", "Out", "In"];
    expect(mappingProblems(headers, { ...signed, moneyOut: "Out", moneyIn: "In" }, ctx)).toContain(
      "Use either one amount column or the money-out and money-in pair, not both.",
    );
    expect(mappingProblems(headers, { ...signed, amount: undefined }, ctx)).toContain(
      "Choose the amount column, or the money-out and money-in columns.",
    );
  });
});
