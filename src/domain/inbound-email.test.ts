import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  attachmentKind,
  bareAddress,
  bodyText,
  effectiveSenders,
  htmlToText,
  ingestInboundEmail,
  parseSenderEntries,
  senderAllowed,
  senderVerdict,
  verifyWebhook,
  type AttachmentMeta,
  type IngestDeps,
  type InboxRowInsert,
  type SenderAuthentication,
} from "./inbound-email";

// A Svix-style secret: "whsec_" + base64 key bytes.
const KEY = Buffer.from("test-signing-key-0123456789");
const SECRET = `whsec_${KEY.toString("base64")}`;
const ID = "msg_2abc";
const BODY = '{"type":"email.received","data":{"email_id":"e1"}}';
const NOW = 1_800_000_000;

function sign(body = BODY, id = ID, ts = String(NOW), key = KEY) {
  return `v1,${createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64")}`;
}

function verify(overrides: Partial<Parameters<typeof verifyWebhook>[0]> = {}) {
  return verifyWebhook({
    id: ID,
    timestamp: String(NOW),
    signature: sign(),
    body: BODY,
    secret: SECRET,
    nowSeconds: NOW,
    ...overrides,
  });
}

describe("verifyWebhook", () => {
  it("accepts a valid signature", () => {
    expect(verify()).toEqual({ ok: true });
  });

  it("rejects a bad signature (wrong key, or a changed body)", () => {
    expect(verify({ signature: sign(BODY, ID, String(NOW), Buffer.from("other-key")) })).toEqual({
      ok: false,
      reason: "bad-signature",
    });
    expect(verify({ body: BODY + " " })).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("rejects a timestamp more than five minutes old, or in the future", () => {
    const old = String(NOW - 301);
    expect(verify({ timestamp: old, signature: sign(BODY, ID, old) })).toEqual({ ok: false, reason: "stale" });
    const future = String(NOW + 301);
    expect(verify({ timestamp: future, signature: sign(BODY, ID, future), nowSeconds: NOW })).toEqual({
      ok: false,
      reason: "stale",
    });
  });

  it("accepts a timestamp just inside the window", () => {
    const edge = String(NOW - 300);
    expect(verify({ timestamp: edge, signature: sign(BODY, ID, edge) })).toEqual({ ok: true });
  });

  it("rejects a request with a missing header", () => {
    expect(verify({ id: null })).toEqual({ ok: false, reason: "missing-headers" });
    expect(verify({ timestamp: null })).toEqual({ ok: false, reason: "missing-headers" });
    expect(verify({ signature: null })).toEqual({ ok: false, reason: "missing-headers" });
  });

  it("accepts when one of several space-separated signatures matches", () => {
    const header = `v1,AAAA ${sign()} v1,BBBB`;
    expect(verify({ signature: header })).toEqual({ ok: true });
  });

  it("ignores entries that are not v1", () => {
    const sig = sign().replace("v1,", "v2,");
    expect(verify({ signature: sig })).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("refuses everything when no secret is configured", () => {
    expect(verify({ secret: undefined })).toEqual({ ok: false, reason: "no-secret" });
    expect(verify({ secret: "" })).toEqual({ ok: false, reason: "no-secret" });
  });

  it("rejects a secret without the whsec_ prefix, or with nothing after it", () => {
    expect(verify({ secret: KEY.toString("base64") })).toEqual({ ok: false, reason: "bad-secret" });
    expect(verify({ secret: "whsec_" })).toEqual({ ok: false, reason: "bad-secret" });
  });

  it("rejects a timestamp that is not a number", () => {
    expect(verify({ timestamp: "12a" })).toEqual({ ok: false, reason: "bad-timestamp" });
  });
});

describe("bareAddress and senderAllowed", () => {
  it("takes the bare address from a display-name From header, in lower case", () => {
    expect(bareAddress('"Telnyx Billing" <Billing@Telnyx.com>')).toBe("billing@telnyx.com");
    expect(bareAddress("billing@telnyx.com")).toBe("billing@telnyx.com");
  });

  it("matches full addresses case-insensitively, ignoring the display name", () => {
    const allowed = ["billing@telnyx.com"];
    expect(senderAllowed("Telnyx <BILLING@telnyx.com>", allowed)).toBe(true);
    expect(senderAllowed("billing@telnyx.co", allowed)).toBe(false);
  });

  it("matches a whole domain entry, and not a look-alike domain", () => {
    const allowed = ["@telnyx.com"];
    expect(senderAllowed("any.person@telnyx.com", allowed)).toBe(true);
    expect(senderAllowed("someone@evil-telnyx.com", allowed)).toBe(false);
    expect(senderAllowed("someone@telnyx.com.evil.io", allowed)).toBe(false);
  });

  it("refuses everyone when the list is empty", () => {
    expect(senderAllowed("billing@telnyx.com", [])).toBe(false);
  });
});

describe("senderVerdict", () => {
  it.each<[string, SenderAuthentication | undefined, "verified" | "failed" | "unknown"]>([
    ["dmarc passes", { dmarc: "pass", dkim: "fail", spf: "fail" }, "verified"],
    ["dkim passes", { dmarc: "fail", dkim: "pass", spf: "fail" }, "verified"],
    ["spf passes", { dmarc: "gray", dkim: "gray", spf: "pass" }, "verified"],
    ["all fail", { dmarc: "fail", dkim: "fail", spf: "fail" }, "failed"],
    ["gray and fail", { dmarc: "gray", dkim: "fail", spf: "gray" }, "failed"],
    ["fields missing, the rest fail", { spf: "fail" }, "failed"],
    ["no result at all", {}, "unknown"],
    ["no authentication at all (older email)", null, "unknown"],
    ["no authentication given", undefined, "unknown"],
    ["a check could not be processed", { dmarc: "processing_failed", dkim: "fail", spf: "fail" }, "unknown"],
    ["a check is unknown", { dmarc: "fail", dkim: "unknown", spf: "gray" }, "unknown"],
  ])("%s", (_name, auth, expected) => {
    expect(senderVerdict(auth)).toBe(expected);
  });
});

describe("parseSenderEntries", () => {
  it("splits lines and commas, lower-cases, and removes duplicates", () => {
    expect(parseSenderEntries("Billing@Telnyx.com\n@meta.com, billing@telnyx.com;")).toEqual({
      entries: ["billing@telnyx.com", "@meta.com"],
      invalid: [],
    });
  });

  it("reports entries that are not an address or @domain", () => {
    expect(parseSenderEntries("ok@a.com\nnot an address\n@bad")).toEqual({
      entries: ["ok@a.com"],
      invalid: ["not an address", "@bad"],
    });
  });
});

describe("effectiveSenders", () => {
  it("uses the saved list when it has entries", () => {
    expect(effectiveSenders(["Billing@Telnyx.com"], ["admin@qnetwork.ai"])).toEqual(["billing@telnyx.com"]);
  });

  it("falls back to the defaults when the setting is empty or missing", () => {
    expect(effectiveSenders([], ["Accounts@qnetwork.ai", "admin@qnetwork.ai"])).toEqual([
      "accounts@qnetwork.ai",
      "admin@qnetwork.ai",
    ]);
    expect(effectiveSenders(undefined, ["admin@qnetwork.ai"])).toEqual(["admin@qnetwork.ai"]);
    expect(effectiveSenders("not a list", ["admin@qnetwork.ai"])).toEqual(["admin@qnetwork.ai"]);
  });
});

describe("attachmentKind", () => {
  it("takes PDF, JPEG and PNG up to 10 MB", () => {
    expect(attachmentKind({ content_type: "application/pdf", size: 1000 })).toEqual({ use: true, mimeType: "application/pdf" });
    expect(attachmentKind({ content_type: "image/jpeg", size: 10 * 1024 * 1024 })).toEqual({ use: true, mimeType: "image/jpeg" });
    expect(attachmentKind({ content_type: "IMAGE/PNG; name=x.png", size: 10 })).toEqual({ use: true, mimeType: "image/png" });
  });

  it("skips other types", () => {
    expect(attachmentKind({ content_type: "application/msword", size: 10 })).toEqual({ use: false, reason: "type" });
    expect(attachmentKind({ content_type: "image/gif", size: 10 })).toEqual({ use: false, reason: "type" });
    // Inline images are logos and signatures, not bills; an inline PDF is still a bill.
    expect(attachmentKind({ content_type: "image/png", size: 10, content_disposition: "inline" })).toEqual({ use: false, reason: "type" });
    expect(attachmentKind({ content_type: "image/png", size: 10, content_disposition: "attachment" })).toEqual({ use: true, mimeType: "image/png" });
    expect(attachmentKind({ content_type: "application/pdf", size: 10, content_disposition: "inline" })).toEqual({ use: true, mimeType: "application/pdf" });
  });

  it("skips anything over 10 MB", () => {
    expect(attachmentKind({ content_type: "application/pdf", size: 10 * 1024 * 1024 + 1 })).toEqual({ use: false, reason: "size" });
  });
});

describe("htmlToText and bodyText", () => {
  it("drops scripts and styles, keeps line breaks, and decodes entities", () => {
    const html =
      "<html><head><style>p{color:red}</style></head><body><script>alert(1)</script>" +
      "<p>Total due&nbsp;<b>412.80</b> USD</p><p>Terms &amp; conditions &#36;&#x41;</p><br>Thanks&lt;3&gt;</body></html>";
    expect(htmlToText(html)).toBe("Total due 412.80 USD\nTerms & conditions $A\n\nThanks<3>");
  });

  it("prefers the plain text part", () => {
    expect(bodyText("  Plain total 5.00  ", "<p>HTML total 9.00</p>")).toBe("Plain total 5.00");
  });

  it("strips the HTML when there is no plain text", () => {
    expect(bodyText("", "<p>Total 9.00</p>")).toBe("Total 9.00");
    expect(bodyText(null, null)).toBe("");
  });

  it("caps long bodies", () => {
    expect(bodyText("x".repeat(30000), null)).toHaveLength(20000);
  });
});

// --- Ingest flow with fakes -------------------------------------------------

const PDF: AttachmentMeta = { id: "a1", filename: "invoice.pdf", content_type: "application/pdf", size: 100, download_url: "https://files.test/a1" };
const PNG: AttachmentMeta = { id: "a2", filename: "scan.png", content_type: "image/png", size: 200, download_url: "https://files.test/a2" };
const DOCX: AttachmentMeta = { id: "a3", filename: "terms.docx", content_type: "application/msword", size: 50, download_url: "https://files.test/a3" };

function fakeDeps(overrides: Partial<IngestDeps> = {}) {
  const inserted: InboxRowInsert[] = [];
  const stored: string[] = [];
  const removed: string[] = [];
  const deps: IngestDeps = {
    allowedSenders: vi.fn(async () => ["billing@telnyx.com"]),
    fetchContent: vi.fn(async () => ({ text: "Total due 412.80 USD", html: null })),
    listAttachments: vi.fn(async () => []),
    download: vi.fn(async () => new Uint8Array(100)),
    storedKeys: vi.fn(async () => new Set<string>()),
    newFilePath: (name) => `inbox/fixed-${name}`,
    storeFile: vi.fn(async (path) => {
      stored.push(path);
    }),
    removeFile: vi.fn(async (path) => {
      removed.push(path);
    }),
    insertRow: vi.fn(async (row) => {
      inserted.push(row);
      return { id: `row-${inserted.length}` };
    }),
    ...overrides,
  };
  return { deps, inserted, stored, removed };
}

const EMAIL = { emailId: "e1", from: "Telnyx <billing@telnyx.com>", subject: "November invoice", messageId: "<m1@telnyx.com>" };

describe("ingestInboundEmail", () => {
  it("creates nothing for a sender that is not on the list", async () => {
    const { deps, inserted, stored } = fakeDeps({ listAttachments: vi.fn(async () => [PDF]) });
    const result = await ingestInboundEmail(deps, { ...EMAIL, from: "stranger@example.com" });
    expect(result).toEqual({ outcome: "rejected", sender: "stranger@example.com" });
    expect(inserted).toHaveLength(0);
    expect(stored).toHaveLength(0);
  });

  it("creates one row per PDF or image, stores the file, and counts skipped attachments", async () => {
    const { deps, inserted, stored } = fakeDeps({ listAttachments: vi.fn(async () => [PDF, PNG, DOCX]) });
    const result = await ingestInboundEmail(deps, EMAIL);

    expect(result).toEqual({
      outcome: "accepted",
      verdict: "unknown",
      inboxIds: ["row-1", "row-2"],
      alreadyStored: 0,
      skippedType: 1,
      skippedSize: 0,
      bodyRow: false,
      noContent: false,
    });
    expect(stored).toEqual(["inbox/fixed-invoice.pdf", "inbox/fixed-scan.png"]);
    expect(inserted[0]).toMatchObject({
      source: "email",
      email_from: "billing@telnyx.com",
      email_subject: "November invoice",
      email_message_id: "<m1@telnyx.com>",
      file_name: "invoice.pdf",
      mime_type: "application/pdf",
      size_bytes: 100,
      storage_path: "inbox/fixed-invoice.pdf",
      created_by: null,
    });
  });

  it("creates one body row when there is no usable attachment", async () => {
    const { deps, inserted, stored } = fakeDeps({ listAttachments: vi.fn(async () => [DOCX]) });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toMatchObject({ outcome: "accepted", bodyRow: true, skippedType: 1 });
    expect(stored).toHaveLength(0);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ email_text: "Total due 412.80 USD", storage_path: null, file_name: null });
  });

  it("skips files already stored for this message, so a re-delivery adds nothing", async () => {
    const { deps, inserted, stored } = fakeDeps({
      listAttachments: vi.fn(async () => [PDF]),
      storedKeys: vi.fn(async () => new Set(["invoice.pdf"])),
    });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toMatchObject({ inboxIds: [], alreadyStored: 1 });
    expect(deps.download).not.toHaveBeenCalled();
    expect(stored).toHaveLength(0);
    expect(inserted).toHaveLength(0);
  });

  it("does not create a second body row for a re-delivered body-only email", async () => {
    const { deps, inserted } = fakeDeps({ storedKeys: vi.fn(async () => new Set([""])) });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toMatchObject({ inboxIds: [], alreadyStored: 1 });
    expect(inserted).toHaveLength(0);
  });

  it("refuses an email whose sender authentication failed: no attachments, no rows, no files", async () => {
    const { deps, inserted, stored } = fakeDeps({
      listAttachments: vi.fn(async () => [PDF, PNG]),
      fetchContent: vi.fn(async () => ({
        text: "Total due 412.80 USD",
        html: null,
        authentication: { spf: "fail", dkim: "gray", dmarc: "fail" } as const,
      })),
    });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toEqual({ outcome: "refused", sender: "billing@telnyx.com", reason: "sender-authentication", verdict: "failed" });
    expect(deps.listAttachments).not.toHaveBeenCalled();
    expect(deps.download).not.toHaveBeenCalled();
    expect(deps.storedKeys).not.toHaveBeenCalled();
    expect(stored).toHaveLength(0);
    expect(inserted).toHaveLength(0);
  });

  it("proceeds when sender authentication is unknown (no authentication on the email)", async () => {
    const { deps, inserted } = fakeDeps({
      listAttachments: vi.fn(async () => [PDF]),
      fetchContent: vi.fn(async () => ({ text: null, html: null, authentication: null })),
    });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toMatchObject({ outcome: "accepted", verdict: "unknown", inboxIds: ["row-1"] });
    expect(inserted).toHaveLength(1);
  });

  it("proceeds and reports verified when sender authentication passes", async () => {
    const { deps, inserted } = fakeDeps({
      listAttachments: vi.fn(async () => [PDF]),
      fetchContent: vi.fn(async () => ({ text: null, html: null, authentication: { spf: "fail", dkim: "pass", dmarc: "pass" } as const })),
    });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toMatchObject({ outcome: "accepted", verdict: "verified", inboxIds: ["row-1"] });
    expect(inserted).toHaveLength(1);
  });

  it("removes the file when the insert reports a duplicate", async () => {
    const { deps, removed } = fakeDeps({
      listAttachments: vi.fn(async () => [PDF]),
      insertRow: vi.fn(async () => null),
    });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toMatchObject({ inboxIds: [], alreadyStored: 1 });
    expect(removed).toEqual(["inbox/fixed-invoice.pdf"]);
  });

  it("removes the stored file and rethrows when the row cannot be written", async () => {
    const { deps, removed } = fakeDeps({
      listAttachments: vi.fn(async () => [PDF]),
      insertRow: vi.fn(async () => {
        throw new Error("database down");
      }),
    });
    await expect(ingestInboundEmail(deps, EMAIL)).rejects.toThrow("database down");
    expect(removed).toEqual(["inbox/fixed-invoice.pdf"]);
  });

  it("rethrows when a download fails, so Resend retries", async () => {
    const { deps } = fakeDeps({
      listAttachments: vi.fn(async () => [PDF]),
      download: vi.fn(async () => {
        throw new Error("Attachment download failed (403)");
      }),
    });
    await expect(ingestInboundEmail(deps, EMAIL)).rejects.toThrow("403");
  });

  it("reports an email with no text and no usable attachment as having no content", async () => {
    const { deps, inserted } = fakeDeps({
      listAttachments: vi.fn(async () => []),
      fetchContent: vi.fn(async () => ({ text: "  ", html: "<style>x</style>" })),
    });
    const result = await ingestInboundEmail(deps, EMAIL);
    expect(result).toMatchObject({ outcome: "accepted", verdict: "unknown", inboxIds: [], noContent: true });
    expect(inserted).toHaveLength(0);
  });
});
