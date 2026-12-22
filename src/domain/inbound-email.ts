import { createHmac, timingSafeEqual } from "node:crypto";
import { BILL_FILE_TYPES, MAX_BILL_FILE_BYTES } from "./expenses";

// Bills that arrive by email (part B). Everything here is pure: the signature check, the sender
// allowlist, the attachment rules, and the ingest flow. The real Resend and database calls are
// passed in by the route (see src/expenses/inbound-email.ts), so the flow is tested with fakes.

/** Resend webhooks are Svix-signed. A request older (or newer) than this is refused. */
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/** Longest email body kept as the item's text. The reader reads the start of anything longer. */
export const MAX_BODY_CHARS = 20000;

export type VerifyFailure = "no-secret" | "missing-headers" | "bad-secret" | "bad-timestamp" | "stale" | "bad-signature";

/**
 * Checks a Svix signature by hand: HMAC-SHA256 over `${id}.${timestamp}.${body}`, keyed with the
 * base64 part of the `whsec_` secret, sent base64 in the `svix-signature` header as `v1,<sig>`
 * (several space-separated entries are allowed; any one may match).
 */
export function verifyWebhook(input: {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  body: string;
  secret: string | undefined;
  nowSeconds: number;
}): { ok: true } | { ok: false; reason: VerifyFailure } {
  if (!input.secret) return { ok: false, reason: "no-secret" };
  if (!input.id || !input.timestamp || !input.signature) return { ok: false, reason: "missing-headers" };

  const secret = /^whsec_(.+)$/.exec(input.secret.trim());
  if (!secret) return { ok: false, reason: "bad-secret" };
  const key = Buffer.from(secret[1], "base64");
  if (key.length === 0) return { ok: false, reason: "bad-secret" };

  if (!/^\d+$/.test(input.timestamp)) return { ok: false, reason: "bad-timestamp" };
  if (Math.abs(input.nowSeconds - Number(input.timestamp)) > SIGNATURE_TOLERANCE_SECONDS) {
    return { ok: false, reason: "stale" };
  }

  const expected = Buffer.from(
    createHmac("sha256", key).update(`${input.id}.${input.timestamp}.${input.body}`).digest("base64"),
  );
  const given = input.signature.split(" ").filter((entry) => entry.startsWith("v1,"));
  const matched = given.some((entry) => {
    const candidate = Buffer.from(entry.slice(3));
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
  return matched ? { ok: true } : { ok: false, reason: "bad-signature" };
}

/** The bare address from a From header ("Name <a@b.com>" or "a@b.com"), lower case. */
export function bareAddress(from: string): string {
  const angled = /<([^<>]+)>\s*$/.exec(from.trim());
  return (angled ? angled[1] : from).trim().toLowerCase();
}

/**
 * Whether a sender may create bill items. Entries are full addresses ("billing@vendor.com") or
 * whole domains ("@vendor.com"). Matching is case-insensitive and ignores display names.
 */
export function senderAllowed(from: string, allowed: string[]): boolean {
  const address = bareAddress(from);
  return allowed.some((entry) => (entry.startsWith("@") ? address.endsWith(entry) : address === entry));
}

/** One SPF, DKIM or DMARC result as Resend's receiving server reports it. */
export type AuthResult = "pass" | "fail" | "gray" | "processing_failed" | "unknown";

/** Resend's "authentication" on a received email. Null for emails received before the field existed. */
export type SenderAuthentication = { spf?: AuthResult; dkim?: AuthResult; dmarc?: AuthResult } | null;

export type SenderVerdict = "verified" | "failed" | "unknown";

/**
 * What the receiving server said about the sender. Verified if any of DMARC, DKIM or SPF passed.
 * Failed if the result is an object, none passed, and none is indeterminate (processing_failed or
 * unknown): only fail, gray or missing. Anything else (no authentication, indeterminate values) is unknown.
 */
export function senderVerdict(auth: SenderAuthentication | undefined): SenderVerdict {
  if (!auth) return "unknown";
  const results = [auth.dmarc, auth.dkim, auth.spf];
  if (results.includes("pass")) return "verified";
  // With no result at all there is nothing to judge, so it is not counted as a failure.
  if (results.every((r) => r === undefined || r === null)) return "unknown";
  const indeterminate = results.some((r) => r === "processing_failed" || r === "unknown");
  if (!indeterminate) return "failed";
  return "unknown";
}

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN = /^@[^\s@]+\.[^\s@]+$/;

/**
 * Reads the allowlist typed in Settings: one entry per line or comma-separated. Returns the
 * normalised entries and any that are not an address or @domain.
 */
export function parseSenderEntries(text: string): { entries: string[]; invalid: string[] } {
  const items = text
    .split(/[\n,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  const unique = [...new Set(items)];
  const invalid = unique.filter((s) => !ADDRESS.test(s) && !DOMAIN.test(s));
  return { entries: unique.filter((s) => !invalid.includes(s)), invalid };
}

/**
 * The allowlist in force: the saved list when it has entries, otherwise the given default
 * (the active accounts and admin users' addresses).
 */
export function effectiveSenders(saved: unknown, defaults: string[]): string[] {
  const list = Array.isArray(saved)
    ? saved.filter((s): s is string => typeof s === "string").map((s) => s.trim().toLowerCase()).filter(Boolean)
    : [];
  return list.length > 0 ? [...new Set(list)] : [...new Set(defaults.map((d) => d.trim().toLowerCase()).filter(Boolean))];
}

export type AttachmentMeta = {
  id: string;
  filename: string;
  content_type: string;
  /** "inline" for images shown in the email body (logos, signatures); "attachment" otherwise. */
  content_disposition?: string | null;
  size: number;
  download_url: string;
};

/**
 * Whether an attachment becomes an inbox item: PDF, JPEG or PNG, at most 10 MB.
 * Images shown inline in the body (logos, signatures) are left out; an inline PDF is still kept.
 */
export function attachmentKind(meta: { content_type: string; size: number; content_disposition?: string | null }):
  | { use: true; mimeType: (typeof BILL_FILE_TYPES)[number] }
  | { use: false; reason: "type" | "size" } {
  const type = meta.content_type.split(";")[0].trim().toLowerCase();
  const allowed = BILL_FILE_TYPES.find((t) => t === type);
  if (!allowed) return { use: false, reason: "type" };
  const inline = (meta.content_disposition ?? "").split(";")[0].trim().toLowerCase() === "inline";
  if (inline && allowed !== "application/pdf") return { use: false, reason: "type" };
  if (meta.size > MAX_BILL_FILE_BYTES) return { use: false, reason: "size" };
  return { use: true, mimeType: allowed };
}

const NAMED_ENTITIES: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/** Plain text from an HTML email body. Drops scripts and styles, keeps line breaks, decodes common entities. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
      if (entity[0] === "#") {
        const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    })
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The text kept for an email with no usable attachment: the plain text if there is any, else the HTML as text. Capped. */
export function bodyText(text: string | null | undefined, html: string | null | undefined): string {
  const plain = (text ?? "").trim();
  const body = plain || htmlToText(html ?? "");
  return body.slice(0, MAX_BODY_CHARS).trim();
}

export type InboundEmail = {
  emailId: string;
  from: string;
  subject: string | null;
  messageId: string | null;
};

export type InboxRowInsert = {
  source: "email";
  email_from: string;
  email_subject: string | null;
  email_message_id: string | null;
  email_text?: string | null;
  storage_path?: string | null;
  file_name?: string | null;
  mime_type?: string | null;
  size_bytes?: number | null;
  created_by: null;
};

/** Every outside call the ingest flow needs. The route supplies the real ones; tests supply fakes. */
export type IngestDeps = {
  allowedSenders(): Promise<string[]>;
  /** Plain text, HTML and sender authentication of the received email (Resend "retrieve received email"). */
  fetchContent(emailId: string): Promise<{ text: string | null; html: string | null; authentication?: SenderAuthentication }>;
  /** Attachment metadata with a short-lived download_url (Resend "list received email attachments"). */
  listAttachments(emailId: string): Promise<AttachmentMeta[]>;
  download(url: string): Promise<Uint8Array>;
  /** File names already stored for this message; "" stands for the body-only row. */
  storedKeys(messageId: string): Promise<Set<string>>;
  newFilePath(fileName: string): string;
  storeFile(path: string, bytes: Uint8Array, mimeType: string): Promise<void>;
  removeFile(path: string): Promise<void>;
  /** Null when the row already exists (same message and file name). */
  insertRow(row: InboxRowInsert): Promise<{ id: string } | null>;
};

export type IngestResult =
  | { outcome: "rejected"; sender: string }
  | { outcome: "refused"; sender: string; reason: "sender-authentication"; verdict: "failed" }
  | {
      outcome: "accepted";
      verdict: "verified" | "unknown";
      inboxIds: string[];
      alreadyStored: number;
      skippedType: number;
      skippedSize: number;
      bodyRow: boolean;
      noContent: boolean;
    };

/**
 * Turns one received email into inbox rows: one per usable attachment, or one from the body
 * when there is no usable attachment. A sender not on the allowlist creates nothing, and neither
 * does an email whose sender authentication failed (SPF, DKIM and DMARC). Rows that
 * already exist are skipped, so a re-delivered email is harmless. Any failure is thrown after
 * removing the file of the row being written, so the caller can answer 500 and Resend retries.
 */
export async function ingestInboundEmail(deps: IngestDeps, email: InboundEmail): Promise<IngestResult> {
  const sender = bareAddress(email.from);
  if (!senderAllowed(sender, await deps.allowedSenders())) return { outcome: "rejected", sender };

  // Retrieved before anything is read from or written to storage, so a refused email leaves no trace.
  const content = await deps.fetchContent(email.emailId);
  const verdict = senderVerdict(content.authentication);
  if (verdict === "failed") return { outcome: "refused", sender, reason: "sender-authentication", verdict };

  const base = {
    source: "email" as const,
    email_from: sender,
    email_subject: email.subject,
    email_message_id: email.messageId,
    created_by: null,
  };
  const stored = email.messageId ? await deps.storedKeys(email.messageId) : new Set<string>();

  const attachments = await deps.listAttachments(email.emailId);
  const usable: { meta: AttachmentMeta; mimeType: (typeof BILL_FILE_TYPES)[number] }[] = [];
  let skippedType = 0;
  let skippedSize = 0;
  for (const meta of attachments) {
    const kind = attachmentKind(meta);
    if (kind.use) usable.push({ meta, mimeType: kind.mimeType });
    else if (kind.reason === "type") skippedType++;
    else skippedSize++;
  }

  const inboxIds: string[] = [];
  let alreadyStored = 0;
  for (const { meta, mimeType } of usable) {
    if (stored.has(meta.filename)) {
      alreadyStored++;
      continue;
    }
    const bytes = await deps.download(meta.download_url);
    if (bytes.length > MAX_BILL_FILE_BYTES) {
      skippedSize++;
      continue;
    }
    const path = deps.newFilePath(meta.filename);
    await deps.storeFile(path, bytes, mimeType);
    try {
      const row = await deps.insertRow({
        ...base,
        storage_path: path,
        file_name: meta.filename,
        mime_type: mimeType,
        size_bytes: bytes.length,
        email_text: null,
      });
      if (row) inboxIds.push(row.id);
      else {
        alreadyStored++;
        await deps.removeFile(path);
      }
    } catch (err) {
      await deps.removeFile(path).catch(() => undefined);
      throw err;
    }
  }

  let bodyRow = false;
  let noContent = false;
  if (usable.length === 0) {
    if (stored.has("")) {
      alreadyStored++;
    } else {
      const text = bodyText(content.text, content.html);
      if (text) {
        const row = await deps.insertRow({ ...base, email_text: text, file_name: null, storage_path: null });
        if (row) {
          inboxIds.push(row.id);
          bodyRow = true;
        } else alreadyStored++;
      } else {
        noContent = true;
      }
    }
  }

  return {
    outcome: "accepted",
    verdict: verdict === "verified" ? "verified" : "unknown",
    inboxIds,
    alreadyStored,
    skippedType,
    skippedSize,
    bodyRow,
    noContent,
  };
}
