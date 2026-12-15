import "server-only";
import { GoogleGenAI } from "@google/genai";
import { readBill, toInboxFields, type BillInput } from "@/src/domain/bill-reading";
import { MAX_READ_ATTEMPTS, STALE_READ_MS } from "@/src/domain/inbox";
import { createAdminClient } from "@/src/supabase/admin";

// Reads inbox items in the background. Runs after an upload (see after() in the expenses actions)
// and from the cron job for items that were left behind. Uses the admin client because there is
// no signed-in user here; the caller has already checked the role.

const NOT_SET_UP = "Bill reading is not set up (GEMINI_API_KEY missing)";
const GAVE_UP = `Reading didn't finish after ${MAX_READ_ATTEMPTS} tries. Fill in the bill by hand.`;

type InboxRow = {
  id: string;
  status: string;
  attempts: number;
  storage_path: string | null;
  mime_type: string | null;
  email_text: string | null;
};

/** Reads one item now. Errors from the network are left as "reading", so cron tries again. */
export async function readInboxItem(id: string): Promise<void> {
  const supabase = createAdminClient();
  const { data: item, error } = await supabase
    .from("bill_inbox")
    .select("id, status, attempts, storage_path, mime_type, email_text")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!item || item.status !== "reading") return;

  if (item.attempts >= MAX_READ_ATTEMPTS) {
    await setFailed(id, GAVE_UP);
    return;
  }

  // Counted when the attempt starts, so an attempt that is killed by a timeout still counts.
  // The conditions make sure only one run starts this attempt.
  const { data: started, error: startError } = await supabase
    .from("bill_inbox")
    .update({ attempts: item.attempts + 1 })
    .eq("id", id)
    .eq("status", "reading")
    .eq("attempts", item.attempts)
    .select("id")
    .maybeSingle();
  if (startError) throw startError;
  if (!started) return;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    await setFailed(id, NOT_SET_UP);
    return;
  }

  const input = await billInput(item as InboxRow);
  if (!input) {
    await setFailed(id, "There is no file or text to read");
    return;
  }

  let outcome;
  try {
    outcome = await readBill(new GoogleGenAI({ apiKey }), input);
  } catch (err) {
    console.error(`Reading inbox item ${id} failed; cron will retry`, err);
    await supabase
      .from("bill_inbox")
      .update({ error: "Reading was interrupted. It will be tried again." })
      .eq("id", id)
      .eq("status", "reading");
    return;
  }

  if (!outcome.ok) {
    await setFailed(id, outcome.error);
    return;
  }

  const { data: currencies, error: currencyError } = await supabase.from("currencies").select("code, decimal_places");
  if (currencyError) throw currencyError;
  const fields = toInboxFields(outcome.reading, currencies ?? []);

  const { error: saveError } = await supabase
    .from("bill_inbox")
    .update({ ...fields, status: "ready", error: null })
    .eq("id", id)
    .eq("status", "reading");
  if (saveError) throw saveError;
}

/** Items still reading after the stale window, from the cron job. Gives up after the last attempt. */
export async function retryStaleReads(now: Date): Promise<string> {
  const supabase = createAdminClient();
  const cutoff = new Date(now.getTime() - STALE_READ_MS).toISOString();
  const { data, error } = await supabase
    .from("bill_inbox")
    .select("id, attempts")
    .eq("status", "reading")
    .lt("updated_at", cutoff)
    .order("updated_at")
    .limit(2);
  if (error) throw error;
  if (data.length === 0) return "none stuck";

  for (const item of data) {
    await readInboxItem(item.id);
  }
  return `${data.length} checked again`;
}

async function billInput(item: InboxRow): Promise<BillInput | null> {
  if (item.storage_path) {
    const supabase = createAdminClient();
    const { data, error } = await supabase.storage.from("bill-files").download(item.storage_path);
    if (error || !data) throw error ?? new Error("The file could not be opened");
    const base64 = Buffer.from(await data.arrayBuffer()).toString("base64");
    if (item.mime_type === "application/pdf") return { kind: "pdf", data: base64 };
    if (item.mime_type === "image/jpeg" || item.mime_type === "image/png") {
      return { kind: "image", mediaType: item.mime_type, data: base64 };
    }
    return null;
  }
  if (item.email_text) return { kind: "text", text: item.email_text };
  return null;
}

async function setFailed(id: string, message: string) {
  const supabase = createAdminClient();
  const { error } = await supabase
    .from("bill_inbox")
    .update({ status: "failed", error: message })
    .eq("id", id)
    .eq("status", "reading");
  if (error) throw error;
}
