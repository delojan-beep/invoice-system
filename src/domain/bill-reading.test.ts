import { describe, expect, it, vi } from "vitest";
import {
  billParts,
  billReadingJsonSchema,
  parseReadingResponse,
  readBill,
  toInboxFields,
  type ReaderClient,
} from "./bill-reading";

const CAD = { code: "CAD", decimal_places: 2 };
const JPY = { code: "JPY", decimal_places: 0 };
const CURRENCIES = [CAD, JPY];

// Recorded answers in the shape generateContent returns (only the fields the reader uses).
function answer(json: unknown, finishReason = "STOP") {
  return {
    candidates: [{ finishReason, content: { role: "model", parts: [{ text: JSON.stringify(json) }] } }],
  };
}

const TELNYX = {
  vendor_name: "Telnyx",
  bill_date: "2026-11-01",
  due_date: "2026-11-15",
  reference: "INV-88213",
  total_amount: "412.80",
  currency: "CAD",
};

const ALL_NULL = {
  vendor_name: null,
  bill_date: null,
  due_date: null,
  reference: null,
  total_amount: null,
  currency: null,
};

const BILL_NOT_READ = "The bill couldn't be read";
const BAD_ANSWER = "The reader's answer was not in the expected format";

describe("parseReadingResponse", () => {
  it("reads a good bill answer", () => {
    expect(parseReadingResponse(answer(TELNYX))).toEqual({ ok: true, reading: TELNYX });
  });

  it("accepts an answer where nothing is shown", () => {
    expect(parseReadingResponse(answer(ALL_NULL))).toEqual({ ok: true, reading: ALL_NULL });
  });

  it("joins text split across several parts", () => {
    const text = JSON.stringify(TELNYX);
    const response = {
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: text.slice(0, 20) }, { text: text.slice(20) }] } }],
    };
    expect(parseReadingResponse(response)).toEqual({ ok: true, reading: TELNYX });
  });

  it("reports a prompt the model blocked", () => {
    expect(parseReadingResponse({ promptFeedback: { blockReason: "SAFETY" } })).toEqual({ ok: false, error: BILL_NOT_READ });
  });

  it("reports an answer stopped for safety, blocklist or prohibited content", () => {
    for (const finishReason of ["SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY"]) {
      expect(parseReadingResponse(answer(TELNYX, finishReason))).toEqual({ ok: false, error: BILL_NOT_READ });
    }
  });

  it("reports an empty answer as a plain failure", () => {
    expect(parseReadingResponse({ candidates: [{ finishReason: "STOP", content: { parts: [] } }] })).toEqual({
      ok: false,
      error: BILL_NOT_READ,
    });
    expect(parseReadingResponse({ candidates: [] })).toEqual({ ok: false, error: BILL_NOT_READ });
    expect(parseReadingResponse({})).toEqual({ ok: false, error: BILL_NOT_READ });
  });

  it("reports an answer cut off at the token limit", () => {
    expect(parseReadingResponse(answer(TELNYX, "MAX_TOKENS"))).toEqual({
      ok: false,
      error: "The bill was too long to read",
    });
  });

  it("reports text that is not JSON", () => {
    const response = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Telnyx, 412.80" }] } }] };
    expect(parseReadingResponse(response)).toEqual({ ok: false, error: BAD_ANSWER });
  });

  it("reports JSON that breaks the schema (bad date, extra key)", () => {
    expect(parseReadingResponse(answer({ ...TELNYX, bill_date: "1 Nov 2026" }))).toEqual({ ok: false, error: BAD_ANSWER });
    expect(parseReadingResponse(answer({ ...TELNYX, notes: "extra" }))).toEqual({ ok: false, error: BAD_ANSWER });
  });
});

describe("toInboxFields", () => {
  it("converts the amount to minor units with the currency's decimal places", () => {
    expect(toInboxFields(TELNYX, CURRENCIES)).toEqual({
      vendor_name: "Telnyx",
      bill_date: "2026-11-01",
      due_date: "2026-11-15",
      reference: "INV-88213",
      amount_minor: 41280,
      currency_code: "CAD",
    });
  });

  it("uses zero decimal places for a currency without minor units", () => {
    const fields = toInboxFields({ ...TELNYX, total_amount: "5000", currency: "JPY" }, CURRENCIES);
    expect(fields.amount_minor).toBe(5000);
    expect(fields.currency_code).toBe("JPY");
  });

  it("leaves currency and amount null for an unknown currency code", () => {
    const fields = toInboxFields({ ...TELNYX, currency: "XYZ" }, CURRENCIES);
    expect(fields.currency_code).toBeNull();
    expect(fields.amount_minor).toBeNull();
    expect(fields.vendor_name).toBe("Telnyx");
  });

  it("leaves the amount null when it has more decimals than the currency allows", () => {
    expect(toInboxFields({ ...TELNYX, total_amount: "412.805" }, CURRENCIES).amount_minor).toBeNull();
  });

  it("keeps nulls as nulls and trims blank text", () => {
    expect(toInboxFields({ ...ALL_NULL, vendor_name: "   ", reference: " " }, CURRENCIES)).toEqual({
      vendor_name: null,
      bill_date: null,
      due_date: null,
      reference: null,
      amount_minor: null,
      currency_code: null,
    });
  });
});

describe("billReadingJsonSchema", () => {
  it("is a strict object with every field required and no $schema key", () => {
    const schema = billReadingJsonSchema();
    expect(schema).not.toHaveProperty("$schema");
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required as string[])].sort()).toEqual(
      ["bill_date", "currency", "due_date", "reference", "total_amount", "vendor_name"].sort(),
    );
  });
});

describe("billParts", () => {
  it("sends a PDF as inline data before the instruction", () => {
    expect(billParts({ kind: "pdf", data: "QUJD" })).toEqual([
      { inlineData: { mimeType: "application/pdf", data: "QUJD" } },
      { text: "Read this bill." },
    ]);
  });

  it("sends an image with its mime type", () => {
    expect(billParts({ kind: "image", mediaType: "image/png", data: "QUJD" })[0]).toEqual({
      inlineData: { mimeType: "image/png", data: "QUJD" },
    });
  });

  it("sends an email body as text", () => {
    expect(billParts({ kind: "text", text: "Total due 412.80 USD" })[0]).toEqual({ text: "Total due 412.80 USD" });
  });
});

describe("readBill", () => {
  it("makes one generateContent call with the agreed model and JSON-schema output", async () => {
    const generateContent = vi.fn().mockResolvedValue(answer(TELNYX));
    const client = { models: { generateContent } } as unknown as ReaderClient;

    const result = await readBill(client, { kind: "pdf", data: "QUJD" });

    expect(result).toEqual({ ok: true, reading: TELNYX });
    expect(generateContent).toHaveBeenCalledTimes(1);
    const params = generateContent.mock.calls[0][0];
    expect(params.model).toBe("gemini-3.5-flash-lite");
    expect(params.contents).toEqual([{ role: "user", parts: billParts({ kind: "pdf", data: "QUJD" }) }]);
    expect(params.config.systemInstruction).toContain("supplier bill");
    expect(params.config.responseMimeType).toBe("application/json");
    expect(params.config.responseJsonSchema).toEqual(billReadingJsonSchema());
    expect(params.config.maxOutputTokens).toBe(16000);
    expect(params.config).not.toHaveProperty("temperature");
  });

  it("returns the failed outcome for a blocked answer without throwing", async () => {
    const generateContent = vi.fn().mockResolvedValue({ promptFeedback: { blockReason: "OTHER" } });
    const client = { models: { generateContent } } as unknown as ReaderClient;
    await expect(readBill(client, { kind: "text", text: "x" })).resolves.toEqual({ ok: false, error: BILL_NOT_READ });
  });

  it("passes network errors up so the caller can retry", async () => {
    const generateContent = vi.fn().mockRejectedValue(new Error("socket hang up"));
    const client = { models: { generateContent } } as unknown as ReaderClient;
    await expect(readBill(client, { kind: "text", text: "x" })).rejects.toThrow("socket hang up");
  });
});
