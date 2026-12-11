"use client";

import { useRef, useState } from "react";
import { BILL_FILE_TYPES, MAX_BILL_FILE_BYTES, billFilePath } from "@/src/domain/expenses";
import { createClient } from "@/src/supabase/browser";
import { Message } from "@/src/ui/controls";
import type { FormState } from "../../actions";

type FileInput = { path: string; fileName: string; mimeType: string; size: number };

/**
 * Uploads a bill file straight from the browser to private Storage, then records it against
 * the bill. Storage rules only accept files in a bill folder for accounts and admin.
 */
export function BillUploader({
  billId,
  record,
}: {
  billId: string;
  record: (file: FileInput) => Promise<FormState>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();

  async function upload(file: File) {
    setError(undefined);
    setMessage(undefined);
    if (!(BILL_FILE_TYPES as readonly string[]).includes(file.type)) return setError("Attach a PDF, JPG or PNG.");
    if (file.size > MAX_BILL_FILE_BYTES) return setError("That file is over 10 MB.");

    setBusy(true);
    try {
      const path = billFilePath(billId, file.name, crypto.randomUUID());
      const { error: uploadError } = await createClient()
        .storage.from("bill-files")
        .upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) return setError("The upload failed. Check your connection and try again.");

      const result = await record({ path, fileName: file.name, mimeType: file.type, size: file.size });
      if (result.error) setError(result.error);
      else setMessage(result.message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-lg border border-dashed border-ink-400 px-3 py-2.5 min-h-11 text-base text-ink-700 hover:bg-ink-50">
        {busy ? "Uploading…" : "Attach bill file"}
        <input
          ref={input}
          type="file"
          accept={BILL_FILE_TYPES.join(",")}
          className="sr-only"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </label>
      <Message error={error} message={message} />
    </div>
  );
}
