import type { GoogleGenAI, Part } from "@google/genai";
import { z } from "zod";
import { parseAmount } from "./money";

// Reads one supplier bill with Gemini and turns the answer into the fields of an inbox item.
// No network or database access here: the API client is injected, so tests use recorded answers.
// The server-only code that creates the real client and runs the items lives in src/expenses/process-inbox.ts.

/**
 * The Gemini model that reads bills. Change it here only.
 * Flash-lite: on the free tier it answers in seconds, where gemini-3.8-flash took 1-2 minutes.
 */
export const READER_MODEL = "gemini-3.5-flash-lite";

export const READER_SYSTEM_PROMPT =
  "You read one supplier bill, invoice or receipt for a company's expense records. " +
  "Return only what the document shows. Use null for anything not shown; never guess. " +
  "The amount is the total charged, including tax, as a plain decimal number such as 412.80. " +
  "Dates are YYYY-MM-DD. The currency is the three-letter ISO 4217 code.";

const READER_MAX_OUTPUT_TOKENS = 16000;

const BILL_TOO_LONG = "The bill was too long to read";
const BILL_NOT_READ = "The bill couldn't be read";
const BAD_ANSWER = "The reader's answer was not in the expected format";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** What the reader returns. Every key is present; null means "not shown". */
export const billReadingSchema = z.strictObject({
  vendor_name: z.string().nullable(),
  bill_date: isoDate.nullable(),
  due_date: isoDate.nullable(),
  reference: z.string().nullable(),
  total_amount: z.string().regex(/^\d+(\.\d+)?$/).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
});

export type BillReading = z.infer<typeof billReadingSchema>;

/** The JSON Schema sent as responseJsonSchema (no top-level $schema key). */
export function billReadingJsonSchema(): Record<string, unknown> {
  const schema = { ...(z.toJSONSchema(billReadingSchema) as Record<string, unknown>) };
  delete schema.$schema;
  return schema;
}

export type BillInput =
  | { kind: "pdf"; data: string }
  | { kind: "image"; mediaType: "image/jpeg" | "image/png"; data: string }
  | { kind: "text"; text: string };

/** The user turn: the document (or the email text), then the instruction. Data is base64 with no line breaks. */
export function billParts(input: BillInput): Part[] {
  const parts: Part[] = [];
  if (input.kind === "pdf") {
    parts.push({ inlineData: { mimeType: "application/pdf", data: input.data } });
  } else if (input.kind === "image") {
    parts.push({ inlineData: { mimeType: input.mediaType, data: input.data } });
  } else {
    parts.push({ text: input.text });
  }
  parts.push({ text: "Read this bill." });
  return parts;
}

export type ReadOutcome =
  | { ok: true; reading: BillReading }
  | { ok: false; error: string };

/** The parts of a generateContent response that the reader looks at. */
export type ReaderResponse = {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  promptFeedback?: { blockReason?: string };
};

// Finish reasons that mean the model stopped for safety or policy, not because of the bill itself.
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
export function parseReadingResponse(response: ReaderResponse): ReadOutcome {
  if (response.promptFeedback?.blockReason) return { ok: false, error: BILL_NOT_READ };

  const candidate = response.candidates?.[0];
  if (!candidate) return { ok: false, error: BILL_NOT_READ };
  if (candidate.finishReason && BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
    return { ok: false, error: BILL_NOT_READ };
  }
  if (candidate.finishReason === "MAX_TOKENS") return { ok: false, error: BILL_TOO_LONG };

  const text = (candidate.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!text) return { ok: false, error: BILL_NOT_READ };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: BAD_ANSWER };
  }

  const parsed = billReadingSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: BAD_ANSWER };
  return { ok: true, reading: parsed.data };
}

export type InboxFields = {
  vendor_name: string | null;
  bill_date: string | null;
  due_date: string | null;
  reference: string | null;
  amount_minor: number | null;
  currency_code: string | null;
};

/**
 * Turns the read answer into inbox fields. The amount is converted with the currency's own
 * decimal places. An unknown currency leaves the currency and the amount null, because an
 * amount without a known currency cannot be stored.
 */
export function toInboxFields(reading: BillReading, currencies: { code: string; decimal_places: number }[]): InboxFields {
  const currency = reading.currency ? currencies.find((c) => c.code === reading.currency) : undefined;
  let amountMinor: number | null = null;
  if (currency && reading.total_amount) {
    const minor = parseAmount(reading.total_amount, currency.decimal_places);
    amountMinor = minor !== null && minor > 0 ? minor : null;
  }
  return {
    vendor_name: clean(reading.vendor_name),
    bill_date: reading.bill_date,
    due_date: reading.due_date,
    reference: clean(reading.reference),
    amount_minor: amountMinor,
    currency_code: currency ? currency.code : null,
  };
}

function clean(value: string | null) {
  const trimmed = value?.trim() ?? "";
  return trimmed ? trimmed : null;
}

/** The part of the Gemini client that reading uses. Tests pass a fake with the same shape. */
export type ReaderClient = Pick<GoogleGenAI, "models">;

/**
 * One Gemini call for one document. Throws on network or server errors (the caller may retry);
 * blocked, cut-off and malformed answers come back as a failed outcome instead.
 */
export async function readBill(client: ReaderClient, input: BillInput): Promise<ReadOutcome> {
  const response = await client.models.generateContent({
    model: READER_MODEL,
    contents: [{ role: "user", parts: billParts(input) }],
    config: {
      systemInstruction: READER_SYSTEM_PROMPT,
      responseMimeType: "application/json",
      responseJsonSchema: billReadingJsonSchema(),
      maxOutputTokens: READER_MAX_OUTPUT_TOKENS,
    },
  });
  return parseReadingResponse(response);
}
