import "server-only";
import { randomUUID } from "node:crypto";
import { inboxFilePath } from "@/src/domain/inbox";
import { effectiveSenders, type IngestDeps, type SenderAuthentication } from "@/src/domain/inbound-email";
import { peopleWithRoles } from "@/src/jobs/data";
import { createAdminClient } from "@/src/supabase/admin";

// The real calls behind the inbound email route: Resend's receiving API, the admin client, and
// the bill-files bucket. Runs with no signed-in user, so it uses the admin client after the
// webhook signature has been checked.

const RESEND = "https://api.resend.com";

async function resend<T>(path: string): Promise<T> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set, so received emails cannot be fetched");
  const res = await fetch(`${RESEND}${path}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`Resend ${res.status} for ${path}`);
  return (await res.json()) as T;
}

/** Everything the ingest flow needs, backed by Resend, Storage and the database. */
export function inboundEmailDeps(): IngestDeps {
  const supabase = createAdminClient();

  return {
    async allowedSenders() {
      const { data, error } = await supabase.from("settings").select("value").eq("key", "bill_inbox_senders").maybeSingle();
      if (error) throw error;
      // Empty or missing: the active accounts and admin users are the senders.
      const saved = effectiveSenders(data?.value, []);
      if (saved.length > 0) return saved;
      return effectiveSenders(null, (await peopleWithRoles(["accounts", "admin"])).map((p) => p.email));
    },

    async fetchContent(emailId) {
      const email = await resend<{ text?: string | null; html?: string | null; authentication?: SenderAuthentication }>(
        `/emails/receiving/${emailId}`,
      );
      return { text: email.text ?? null, html: email.html ?? null, authentication: email.authentication ?? null };
    },

    async listAttachments(emailId) {
      const list = await resend<{ data: { id: string; filename: string; content_type: string; content_disposition?: string | null; size: number; download_url: string }[] }>(
        `/emails/receiving/${emailId}/attachments?limit=100`,
      );
      return list.data.map((a) => ({
        id: a.id,
        filename: a.filename,
        content_type: a.content_type,
        content_disposition: a.content_disposition ?? null,
        size: a.size,
        download_url: a.download_url,
      }));
    },

    // The download link is short-lived, so this runs straight after the list call.
    async download(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Attachment download failed (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    },

    async storedKeys(messageId) {
      const { data, error } = await supabase.from("bill_inbox").select("file_name").eq("email_message_id", messageId);
      if (error) throw error;
      return new Set(data.map((r) => r.file_name ?? ""));
    },

    newFilePath: (fileName) => inboxFilePath(fileName, randomUUID()),

    async storeFile(path, bytes, mimeType) {
      const { error } = await supabase.storage
        .from("bill-files")
        .upload(path, bytes, { contentType: mimeType, upsert: false });
      if (error) throw error;
    },

    async removeFile(path) {
      await supabase.storage.from("bill-files").remove([path]);
    },

    async insertRow(row) {
      const { data, error } = await supabase.from("bill_inbox").insert(row).select("id").single();
      // 23505: the same message and file name are already stored. That is a re-delivery, not an error.
      if (error?.code === "23505") return null;
      if (error) throw error;
      return { id: data.id };
    },
  };
}
