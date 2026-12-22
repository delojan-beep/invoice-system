import { describe, expect, it, vi } from "vitest";
import {
  defaultImportFrom,
  importTelnyxInvoices,
  invoicesToImport,
  parseTelnyxLink,
  parseTelnyxList,
  runTelnyxImport,
  telnyxDedupeKey,
  telnyxFileName,
  telnyxImportDetail,
  telnyxImportFrom,
  telnyxMonthLabel,
  telnyxPdfProblem,
  telnyxSubject,
  type TelnyxImportDeps,
  type TelnyxInboxRow,
  type TelnyxInvoice,
} from "./telnyx";

const PDF = new TextEncoder().encode("%PDF-1.7 fake bill");
const ID_JAN = "11111111-1111-4111-8111-111111111111";
const ID_FEB = "22222222-2222-4222-8222-222222222222";
const ID_MAR = "33333333-3333-4333-8333-333333333333";

function invoice(id: string, periodStart: string, periodEnd: string): TelnyxInvoice {
  return { invoice_id: id, period_start: periodStart, period_end: periodEnd, paid: false };
}

const JAN = invoice(ID_JAN, "2027-01-01", "2027-01-31");
const FEB = invoice(ID_FEB, "2027-02-01", "2027-02-28");
const MAR = invoice(ID_MAR, "2027-03-01", "2027-03-31");

describe("parseTelnyxList and parseTelnyxLink", () => {
  it("reads the invoices in a list response and drops fields it does not use", () => {
    const parsed = parseTelnyxList({
      meta: { total_results: 1, total_pages: 1, page_number: 1, page_size: 20 },
      data: [{ invoice_id: ID_JAN, file_id: ID_FEB, period_start: "2027-01-01", period_end: "2027-01-31", paid: true, url: "x" }],
    });
    expect(parsed).toEqual([{ invoice_id: ID_JAN, period_start: "2027-01-01", period_end: "2027-01-31", paid: true }]);
  });

  it("throws a clear error for an unexpected list", () => {
    expect(() => parseTelnyxList({ data: [{ invoice_id: "not-a-uuid" }] })).toThrow("unexpected format");
  });

  it("reads the download link from a get-link response", () => {
    expect(parseTelnyxLink({ data: { download_url: "https://files.example.com/a.pdf" } })).toBe("https://files.example.com/a.pdf");
  });

  it("throws when the link is missing", () => {
    expect(() => parseTelnyxLink({ data: {} })).toThrow("unexpected format");
  });
});

describe("labels and dates", () => {
  it("builds the dedupe key, subject and file name from the invoice", () => {
    expect(telnyxDedupeKey(ID_JAN)).toBe(`telnyx:${ID_JAN}`);
    expect(telnyxMonthLabel("2027-01-01")).toBe("Jan 2027");
    expect(telnyxSubject("2027-12-01")).toBe("Telnyx invoice Dec 2027");
    expect(telnyxFileName("2027-01-01")).toBe("telnyx-2027-01-01.pdf");
  });

  it("defaults the import start to the first day of the previous month, in UTC", () => {
    expect(defaultImportFrom(new Date("2026-12-18T10:00:00Z"))).toBe("2026-11-01");
    expect(defaultImportFrom(new Date("2027-01-03T00:30:00Z"))).toBe("2026-12-01");
    expect(defaultImportFrom(new Date("2026-12-01T00:00:00Z"))).toBe("2026-11-01");
  });

  it("uses TELNYX_IMPORT_FROM when it is a valid date and the default when blank", () => {
    const today = new Date("2026-12-18T10:00:00Z");
    expect(telnyxImportFrom(" 2026-06-01 ", today)).toBe("2026-06-01");
    expect(telnyxImportFrom("", today)).toBe("2026-11-01");
    expect(telnyxImportFrom(undefined, today)).toBe("2026-11-01");
  });

  it("rejects a TELNYX_IMPORT_FROM that is not a real date", () => {
    const today = new Date("2026-12-18T10:00:00Z");
    expect(() => telnyxImportFrom("2026-02-30", today)).toThrow("TELNYX_IMPORT_FROM must be a date");
    expect(() => telnyxImportFrom("01/06/2026", today)).toThrow("TELNYX_IMPORT_FROM must be a date");
  });
});

describe("invoicesToImport", () => {
  it("keeps invoices whose period ends on or after importFrom, oldest first, at most the limit", () => {
    const old = invoice("44444444-4444-4444-8444-444444444444", "2026-10-01", "2026-10-31");
    const picked = invoicesToImport({
      invoices: [MAR, JAN, old, FEB],
      alreadyImported: new Set(),
      importFrom: "2027-01-01",
      limit: 2,
    });
    expect(picked.map((i) => i.invoice_id)).toEqual([ID_JAN, ID_FEB]);
  });

  it("skips invoices already imported", () => {
    const picked = invoicesToImport({
      invoices: [JAN, FEB, MAR],
      alreadyImported: new Set([telnyxDedupeKey(ID_JAN)]),
      importFrom: "2027-01-01",
      limit: 2,
    });
    expect(picked.map((i) => i.invoice_id)).toEqual([ID_FEB, ID_MAR]);
  });

  it("keeps an invoice whose period ends exactly on importFrom", () => {
    const picked = invoicesToImport({ invoices: [JAN], alreadyImported: new Set(), importFrom: "2027-01-31", limit: 2 });
    expect(picked).toHaveLength(1);
  });
});

describe("telnyxPdfProblem", () => {
  it("accepts a PDF", () => {
    expect(telnyxPdfProblem(PDF)).toBeNull();
  });

  it("rejects bytes that are not a PDF", () => {
    expect(telnyxPdfProblem(new TextEncoder().encode("<html>login</html>"))).toBe("the download is not a PDF");
  });

  it("rejects a PDF over 10 MB", () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PDF.subarray(0, 5));
    expect(telnyxPdfProblem(big)).toBe("the PDF is larger than 10 MB");
  });
});

/** Fake deps: every call is recorded so the tests can check what happened. */
function fakeDeps(overrides: Partial<TelnyxImportDeps> = {}) {
  const stored: string[] = [];
  const removed: string[] = [];
  const rows: TelnyxInboxRow[] = [];
  const read: string[] = [];
  const deps: TelnyxImportDeps = {
    listRecent: vi.fn(async () => [MAR, FEB, JAN]),
    importedKeys: vi.fn(async () => new Set<string>()),
    downloadUrl: vi.fn(async (id: string) => `https://files.example.com/${id}.pdf`),
    download: vi.fn(async () => PDF),
    newFilePath: (fileName: string) => `inbox/test-${fileName}`,
    storeFile: vi.fn(async (path: string) => {
      stored.push(path);
    }),
    removeFile: vi.fn(async (path: string) => {
      removed.push(path);
    }),
    insertRow: vi.fn(async (row: TelnyxInboxRow) => {
      rows.push(row);
      return { id: `row-${rows.length}` };
    }),
    readItem: vi.fn(async (id: string) => {
      read.push(id);
    }),
    ...overrides,
  };
  return { deps, stored, removed, rows, read };
}

describe("importTelnyxInvoices", () => {
  it("imports the oldest two new invoices and reads each one", async () => {
    const { deps, stored, rows, read } = fakeDeps();
    const result = await importTelnyxInvoices(deps, { importFrom: "2027-01-01" });

    expect(result.imported).toEqual(["Jan 2027", "Feb 2027"]);
    expect(result.failed).toEqual([]);
    expect(stored).toEqual(["inbox/test-telnyx-2027-01-01.pdf", "inbox/test-telnyx-2027-02-01.pdf"]);
    expect(rows[0]).toEqual({
      source: "api",
      email_from: "Telnyx API",
      email_subject: "Telnyx invoice Jan 2027",
      email_message_id: `telnyx:${ID_JAN}`,
      storage_path: "inbox/test-telnyx-2027-01-01.pdf",
      file_name: "telnyx-2027-01-01.pdf",
      mime_type: "application/pdf",
      size_bytes: PDF.length,
      created_by: null,
    });
    expect(read).toEqual(["row-1", "row-2"]);
  });

  it("does nothing when every invoice is already imported", async () => {
    const { deps, rows } = fakeDeps({
      importedKeys: vi.fn(async () => new Set([ID_JAN, ID_FEB, ID_MAR].map(telnyxDedupeKey))),
    });
    const result = await importTelnyxInvoices(deps, { importFrom: "2027-01-01" });
    expect(result).toEqual({ imported: [], skipped: 0, failed: [] });
    expect(rows).toEqual([]);
    expect(deps.downloadUrl).not.toHaveBeenCalled();
  });

  it("rejects a download that is not a PDF, stores nothing and carries on with the next", async () => {
    const download = vi.fn(async (url: string) =>
      url.includes(ID_JAN) ? new TextEncoder().encode("<html>sign in</html>") : PDF,
    );
    const { deps, stored, rows } = fakeDeps({ download });
    const result = await importTelnyxInvoices(deps, { importFrom: "2027-01-01" });

    expect(result.failed).toEqual(["Jan 2027: the download is not a PDF"]);
    expect(result.imported).toEqual(["Feb 2027"]);
    expect(stored).toEqual(["inbox/test-telnyx-2027-02-01.pdf"]);
    expect(rows).toHaveLength(1);
  });

  it("removes the stored file and skips when another run inserted the same invoice first", async () => {
    const insertRow = vi.fn(async () => null);
    const { deps, stored, removed, read } = fakeDeps({ insertRow });
    const result = await importTelnyxInvoices(deps, { importFrom: "2027-01-01", limit: 1 });

    expect(result).toEqual({ imported: [], skipped: 1, failed: [] });
    expect(stored).toEqual(["inbox/test-telnyx-2027-01-01.pdf"]);
    expect(removed).toEqual(["inbox/test-telnyx-2027-01-01.pdf"]);
    expect(read).toEqual([]);
  });

  it("removes the stored file when the insert fails, and reports the failure", async () => {
    const insertRow = vi.fn(async () => {
      throw new Error("database is down");
    });
    const { deps, removed } = fakeDeps({ insertRow });
    const result = await importTelnyxInvoices(deps, { importFrom: "2027-01-01", limit: 1 });

    expect(result.failed).toEqual(["Jan 2027: database is down"]);
    expect(removed).toEqual(["inbox/test-telnyx-2027-01-01.pdf"]);
  });

  it("keeps going when reading one item fails; the row stays for the cron job", async () => {
    const readItem = vi.fn(async () => {
      throw new Error("Gemini 503");
    });
    const { deps } = fakeDeps({ readItem });
    const result = await importTelnyxInvoices(deps, { importFrom: "2027-01-01" });
    expect(result.imported).toEqual(["Jan 2027", "Feb 2027"]);
  });

  it("throws when the invoice list cannot be read", async () => {
    const { deps } = fakeDeps({
      listRecent: vi.fn(async () => {
        throw new Error("Telnyx rejected the API key (HTTP 401). Check TELNYX_API_KEY.");
      }),
    });
    await expect(importTelnyxInvoices(deps, { importFrom: "2027-01-01" })).rejects.toThrow("HTTP 401");
  });
});

describe("telnyxImportDetail", () => {
  it("says what happened in one line", () => {
    expect(telnyxImportDetail({ imported: ["Jan 2027"], skipped: 0, failed: ["Feb 2027: Telnyx is unavailable (HTTP 503). Will try again on the next run."] })).toBe(
      "imported 1 (Jan 2027); failed 1: Feb 2027: Telnyx is unavailable (HTTP 503). Will try again on the next run.",
    );
    expect(telnyxImportDetail({ imported: [], skipped: 0, failed: [] })).toBe("nothing new");
    expect(telnyxImportDetail({ imported: [], skipped: 1, failed: [] })).toBe("1 already imported by another run");
  });
});

describe("runTelnyxImport", () => {
  const today = new Date("2026-12-18T10:00:00Z");

  it("is skipped with no key, and never builds the deps", async () => {
    const deps = vi.fn();
    const detail = await runTelnyxImport({ apiKey: undefined, importFromEnv: undefined, today, deps });
    expect(detail).toBe("skipped: TELNYX_API_KEY not set");
    expect(deps).not.toHaveBeenCalled();
  });

  it("uses the default start date when TELNYX_IMPORT_FROM is blank", async () => {
    const { deps: fake } = fakeDeps({ listRecent: vi.fn(async () => [invoice(ID_JAN, "2026-11-01", "2026-11-30")]) });
    const detail = await runTelnyxImport({ apiKey: "key", importFromEnv: "", today, deps: () => fake });
    expect(detail).toBe("imported 1 (Nov 2026)");
  });

  it("fails with a clear message for a bad TELNYX_IMPORT_FROM", async () => {
    await expect(
      runTelnyxImport({ apiKey: "key", importFromEnv: "soon", today, deps: () => fakeDeps().deps }),
    ).rejects.toThrow("TELNYX_IMPORT_FROM must be a date");
  });
});
