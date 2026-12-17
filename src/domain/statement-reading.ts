import { z } from "zod";
import type { ColumnMapping } from "./bank-import/mapping";
import type { RawTable } from "./bank-import/types";
import { READER_MODEL, type ReaderClient, type ReaderResponse } from "./bill-reading";

// Reads a bank statement PDF with Gemini and turns the answer into a table in the same shape as a
// CSV, so the existing column mapping, preview and import steps handle it unchanged.
// No network or database access here: the API client is injected, so tests use recorded answers.
// The server action that creates the real client lives in app/(app)/expenses/bank/import/pdf-actions.ts.

export const STATEMENT_READER_MAX_OUTPUT_TOKENS = 65536;

export const STATEMENT_SYSTEM_PROMPT =
  "You read one bank or card statement for a company's expense records. " +
  "List every transaction row in the statement, across all pages, in the order shown. " +
  "Skip opening and closing balances, running-balance-only lines, subtotals, totals and summary lines. " +
  "Never invent rows or values. Use null for anything not shown; never guess. " +
  "Dates are YYYY-MM-DD. If a row shows no year, infer it from the statement period. " +
  "Amounts are plain decimals with a dot and no thousands separators. " +
  "The sign comes from the debit and credit columns: a debit, withdrawal or payment out is negative, " +
  "a credit, deposit or payment in is positive. " +
  "The currency is the three-letter ISO 4217 code of the account, if printed.";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One transaction row as the reader returns it. */
export const statementRowSchema = z.strictObject({
  date: isoDate,
  description: z.string(),
  /** Signed decimal with ".": negative = money out, positive = money in. */
  amount: z.string().regex(/^[+-]?\d+(\.\d+)?$/),
  reference: z.string().nullable(),
});

/** What the reader returns for a whole statement. */
export const statementReadingSchema = z.strictObject({
  currency: z.string().regex(/^[A-Za-z]{3}$/).nullable(),
  rows: z.array(statementRowSchema),
});

export type StatementRow = z.infer<typeof statementRowSchema>;
export type StatementReading = z.infer<typeof statementReadingSchema>;

/** The JSON Schema sent as responseJsonSchema (no top-level $schema key). */
export function statementReadingJsonSchema(): Record<string, unknown> {
  const schema = { ...(z.toJSONSchema(statementReadingSchema) as Record<string, unknown>) };
  delete schema.$schema;
  return schema;
}

export type StatementOutcome = { ok: true; reading: StatementReading } | { ok: false; error: string };

const STATEMENT_TOO_LONG = "The statement was too long to read";
const STATEMENT_NOT_READ = "The statement couldn't be read";
const BAD_ANSWER = "The reader's answer was not in the expected format";

// Finish reasons that mean the model stopped for safety or policy, not because of the statement itself.
const BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "RECITATION",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
]);

/**
 * Checks Gemini's answer against the schema. Blocked prompts and answers, empty answers, cut-off
 * answers and anything that is not the expected JSON end in a short, plain error. Nothing here retries.
 */
export function parseStatementResponse(response: ReaderResponse): StatementOutcome {
  if (response.promptFeedback?.blockReason) return { ok: false, error: STATEMENT_NOT_READ };

  const candidate = response.candidates?.[0];
  if (!candidate) return { ok: false, error: STATEMENT_NOT_READ };
  if (candidate.finishReason && BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
    return { ok: false, error: STATEMENT_NOT_READ };
  }
  if (candidate.finishReason === "MAX_TOKENS") return { ok: false, error: STATEMENT_TOO_LONG };

  const text = (candidate.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!text) return { ok: false, error: STATEMENT_NOT_READ };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: BAD_ANSWER };
  }

  const parsed = statementReadingSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: BAD_ANSWER };
  return { ok: true, reading: parsed.data };
}

/** The headers of the table built from a statement. Same order as the reader's row fields. */
export const STATEMENT_HEADERS = ["Date", "Description", "Amount", "Currency", "Reference"] as const;

/**
 * Turns the reader's rows into a table with the headers above, and the column mapping that goes
 * with it. The Currency column is only mapped when the statement shows a currency; otherwise the
 * account's currency is used for every row.
 */
export function statementToTable(reading: StatementReading): { table: RawTable; mapping: ColumnMapping } {
  const currency = reading.currency?.trim().toUpperCase() || null;
  const table: RawTable = {
    headers: [...STATEMENT_HEADERS],
    rows: reading.rows.map((row) => [row.date, row.description, row.amount, currency ?? "", row.reference ?? ""]),
  };
  const mapping: ColumnMapping = {
    date: "Date",
    description: "Description",
    amount: "Amount",
    currency: currency ? "Currency" : undefined,
    reference: "Reference",
    dateFormat: "YYYY-MM-DD",
    decimalSeparator: ".",
    flipSign: false,
  };
  return { table, mapping };
}

/**
 * One Gemini call for one statement PDF (base64, no line breaks). Throws on network or server
 * errors so the caller can retry; blocked, cut-off and malformed answers come back as a failed outcome.
 */
export async function readStatement(client: ReaderClient, pdfBase64: string): Promise<StatementOutcome> {
  const response = await client.models.generateContent({
    model: READER_MODEL,
    contents: [
      {
        role: "user",
        parts: [{ inlineData: { mimeType: "application/pdf", data: pdfBase64 } }, { text: "Read this statement." }],
      },
    ],
    config: {
      systemInstruction: STATEMENT_SYSTEM_PROMPT,
      responseMimeType: "application/json",
      responseJsonSchema: statementReadingJsonSchema(),
      maxOutputTokens: STATEMENT_READER_MAX_OUTPUT_TOKENS,
    },
  });
  return parseStatementResponse(response);
}
