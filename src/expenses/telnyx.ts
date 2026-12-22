import "server-only";
import { randomUUID } from "node:crypto";
import { inboxFilePath } from "@/src/domain/inbox";
import { MAX_BILL_FILE_BYTES } from "@/src/domain/expenses";
import { parseTelnyxLink, parseTelnyxList, type TelnyxImportDeps } from "@/src/domain/telnyx";
import { readInboxItem } from "@/src/expenses/process-inbox";
import { createAdminClient } from "@/src/supabase/admin";

// The real calls behind the Telnyx invoice import: the Telnyx API (Bearer key), the bill-files
// bucket and bill_inbox. Runs from cron with no signed-in user, so it uses the admin client.

const TELNYX = "https://api.telnyx.com/v2";

function statusError(status: number): string {
  if (status === 401 || status === 403) return `Telnyx rejected the API key (HTTP ${status}). Check TELNYX_API_KEY.`;
  if (status === 429) return "Telnyx rate limit reached (HTTP 429). Will try again on the next run.";
  if (status >= 500) return `Telnyx is unavailable (HTTP ${status}). Will try again on the next run.`;
  return `Telnyx answered HTTP ${status}`;
}

async function telnyxGet(path: string, apiKey: string): Promise<unknown> {
  const res = await fetch(`${TELNYX}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(statusError(res.status));
  return res.json();
}

/** Everything the Telnyx import needs, backed by the Telnyx API, Storage and the database. */
export function telnyxDeps(apiKey: string): TelnyxImportDeps {
  const supabase = createAdminClient();

  return {
    async listRecent() {
      const json = await telnyxGet("/invoices?sort=-period_start&page[number]=1&page[size]=20", apiKey);
      return parseTelnyxList(json);
    },

    async importedKeys(keys) {
      if (keys.length === 0) return new Set();
      const { data, error } = await supabase.from("bill_inbox").select("email_message_id").in("email_message_id", keys);
      if (error) throw error;
      return new Set(data.map((r) => r.email_message_id ?? ""));
    },

    async downloadUrl(invoiceId) {
      const json = await telnyxGet(`/invoices/${encodeURIComponent(invoiceId)}?action=link`, apiKey);
      return parseTelnyxLink(json);
    },

    // The link is short-lived, so this runs straight after downloadUrl.
    async download(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`The PDF download failed (HTTP ${res.status})`);
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > MAX_BILL_FILE_BYTES) throw new Error("the PDF is larger than 10 MB");
      return new Uint8Array(await res.arrayBuffer());
    },

    newFilePath: (fileName) => inboxFilePath(fileName, randomUUID()),

    async storeFile(path, bytes, mimeType) {
      const { error } = await supabase.storage.from("bill-files").upload(path, bytes, { contentType: mimeType, upsert: false });
      if (error) throw error;
    },

    async removeFile(path) {
      await supabase.storage.from("bill-files").remove([path]);
    },

    async insertRow(row) {
      const { data, error } = await supabase.from("bill_inbox").insert(row).select("id").single();
      // 23505: the same invoice is already in the inbox. Another run got there first.
      if (error?.code === "23505") return null;
      if (error) throw error;
      return { id: data.id };
    },

    readItem: (id) => readInboxItem(id),
  };
}
