import { describe, expect, it, vi } from "vitest";
import { mapRows } from "./bank-import/mapping";
import type { ReaderClient } from "./bill-reading";
import {
  parseStatementResponse,
  readStatement,
  statementToTable,
  type StatementReading,
} from "./statement-reading";

const CURRENCIES = { CAD: 2, JPY: 0 };

// Recorded answers in the shape generateContent returns (only the fields the reader uses).
function answer(json: unknown, finishReason = "STOP") {
  return {
    candidates: [{ finishReason, content: { role: "model", parts: [{ text: JSON.stringify(json) }] } }],
  };
}

const STATEMENT: StatementReading = {
  currency: "CAD",
  rows: [
    { date: "2026-11-02", description: "Telnyx monthly", amount: "-412.80", reference: "INV-88213" },
    { date: "2026-11-03", description: "Client payment", amount: "1500.00", reference: null },
    { date: "2026-11-04", description: "Office supplies", amount: "-19.99", reference: null },
  ],
};

describe("parseStatementResponse", () => {
  it("reads debit (negative) and credit (positive) rows", () => {
    expect(parseStatementResponse(answer(STATEMENT))).toEqual({ ok: true, reading: STATEMENT });
  });

  it("accepts a statement with no transaction rows", () => {
    const empty = { currency: null, rows: [] };
    expect(parseStatementResponse(answer(empty))).toEqual({ ok: true, reading: empty });
  });

  it("rejects an amount with a thousands separator", () => {
    const bad = { currency: "CAD", rows: [{ date: "2026-11-02", description: "x", amount: "1,500.00", reference: null }] };
    expect(parseStatementResponse(answer(bad))).toEqual({
      ok: false,
      error: "The reader's answer was not in the expected format",
    });
  });

  it("rejects a date that is not YYYY-MM-DD", () => {
    const bad = { currency: "CAD", rows: [{ date: "02/11/2026", description: "x", amount: "-1.00", reference: null }] };
    expect(parseStatementResponse(answer(bad)).ok).toBe(false);
  });

  it("rejects an answer with an extra key", () => {
    expect(parseStatementResponse(answer({ ...STATEMENT, balance: "100.00" })).ok).toBe(false);
  });

  it("reports invalid JSON as a bad answer", () => {
    const response = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "{not json" }] } }] };
    expect(parseStatementResponse(response)).toEqual({
      ok: false,
      error: "The reader's answer was not in the expected format",
    });
  });

  it("reports a truncated answer as too long", () => {
    expect(parseStatementResponse(answer({ currency: null, rows: [] }, "MAX_TOKENS"))).toEqual({
      ok: false,
      error: "The statement was too long to read",
    });
  });

  it("reports a blocked answer as not read", () => {
    expect(parseStatementResponse(answer(STATEMENT, "SAFETY"))).toEqual({
      ok: false,
      error: "The statement couldn't be read",
    });
  });

  it("reports a blocked prompt as not read", () => {
    expect(parseStatementResponse({ promptFeedback: { blockReason: "OTHER" } })).toEqual({
      ok: false,
      error: "The statement couldn't be read",
    });
  });

  it("reports an empty answer as not read", () => {
    expect(parseStatementResponse({ candidates: [{ finishReason: "STOP", content: { parts: [] } }] })).toEqual({
      ok: false,
      error: "The statement couldn't be read",
    });
    expect(parseStatementResponse({ candidates: [] })).toEqual({
      ok: false,
      error: "The statement couldn't be read",
    });
  });
});

describe("statementToTable", () => {
  it("builds a table with the statement headers and a mapping that uses them", () => {
    const { table, mapping } = statementToTable(STATEMENT);
    expect(table.headers).toEqual(["Date", "Description", "Amount", "Currency", "Reference"]);
    expect(table.rows[0]).toEqual(["2026-11-02", "Telnyx monthly", "-412.80", "CAD", "INV-88213"]);
    expect(table.rows[1]).toEqual(["2026-11-03", "Client payment", "1500.00", "CAD", ""]);
    expect(mapping).toEqual({
      date: "Date",
      description: "Description",
      amount: "Amount",
      currency: "Currency",
      reference: "Reference",
      dateFormat: "YYYY-MM-DD",
      decimalSeparator: ".",
      flipSign: false,
    });
  });

  it("leaves the currency unmapped when the statement shows none", () => {
    const { table, mapping } = statementToTable({ ...STATEMENT, currency: null });
    expect(mapping.currency).toBeUndefined();
    expect(table.rows[0][3]).toBe("");
  });

  it("gives an empty table for a statement with no rows", () => {
    const { table } = statementToTable({ currency: null, rows: [] });
    expect(table.rows).toEqual([]);
  });
});

describe("statementToTable with mapRows", () => {
  it("maps every row to a pdf-sourced transaction with the right signs", () => {
    const { table, mapping } = statementToTable(STATEMENT);
    const result = mapRows(table, mapping, { defaultCurrency: "CAD", currencies: CURRENCIES }, "pdf");

    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        source: "pdf",
        rowNumber: 1,
        bookedOn: "2026-11-02",
        description: "Telnyx monthly",
        counterparty: null,
        reference: "INV-88213",
        externalId: null,
        amountMinor: -41280,
        currencyCode: "CAD",
      },
      {
        source: "pdf",
        rowNumber: 2,
        bookedOn: "2026-11-03",
        description: "Client payment",
        counterparty: null,
        reference: null,
        externalId: null,
        amountMinor: 150000,
        currencyCode: "CAD",
      },
      {
        source: "pdf",
        rowNumber: 3,
        bookedOn: "2026-11-04",
        description: "Office supplies",
        counterparty: null,
        reference: null,
        externalId: null,
        amountMinor: -1999,
        currencyCode: "CAD",
      },
    ]);
  });

  it("uses the account currency when the statement shows none", () => {
    const { table, mapping } = statementToTable({ ...STATEMENT, currency: null });
    const result = mapRows(table, mapping, { defaultCurrency: "CAD", currencies: CURRENCIES });
    expect(result.errors).toEqual([]);
    expect(result.rows[0].currencyCode).toBe("CAD");
    expect(result.rows[0].source).toBe("csv");
  });

  it("reports a row whose date is impossible instead of dropping the rest", () => {
    const { table, mapping } = statementToTable({
      currency: "CAD",
      rows: [
        { date: "2026-02-30", description: "Bad date", amount: "-1.00", reference: null },
        { date: "2026-02-01", description: "Fine", amount: "-1.00", reference: null },
      ],
    });
    const result = mapRows(table, mapping, { defaultCurrency: "CAD", currencies: CURRENCIES }, "pdf");
    expect(result.rows.map((r) => r.description)).toEqual(["Fine"]);
    expect(result.errors).toEqual([{ row: 1, reason: '"2026-02-30" is not a date in the format YYYY-MM-DD' }]);
  });
});

describe("readStatement", () => {
  it("makes one generateContent call with the PDF inline and JSON-schema output", async () => {
    const generateContent = vi.fn().mockResolvedValue(answer(STATEMENT));
    const client = { models: { generateContent } } as unknown as ReaderClient;

    const outcome = await readStatement(client, "UERGLQ==");

    expect(outcome).toEqual({ ok: true, reading: STATEMENT });
    expect(generateContent).toHaveBeenCalledTimes(1);
    const args = generateContent.mock.calls[0][0];
    expect(args.model).toBe("gemini-3.5-flash-lite");
    expect(args.contents[0].parts[0]).toEqual({ inlineData: { mimeType: "application/pdf", data: "UERGLQ==" } });
    expect(args.config.responseMimeType).toBe("application/json");
    expect(args.config.maxOutputTokens).toBe(65536);
    expect(args.config.responseJsonSchema).not.toHaveProperty("$schema");
  });

  it("passes network errors up so the caller can retry", async () => {
    const failure = new Error("503");
    const client = { models: { generateContent: vi.fn().mockRejectedValue(failure) } } as unknown as ReaderClient;
    await expect(readStatement(client, "UERGLQ==")).rejects.toBe(failure);
  });
});
