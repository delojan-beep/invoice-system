"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { BILL_FILE_TYPES, MAX_BILL_FILE_BYTES } from "@/src/domain/expenses";
import { inboxFilePath } from "@/src/domain/inbox";
import { createClient } from "@/src/supabase/browser";
import { Btn, Message } from "@/src/ui/controls";
import { createInboxItem } from "../../actions";

/**
 * Uploads a bill to the inbox: the file goes straight to private Storage, then the inbox item is
 * recorded and reading starts. Then the person lands on the item's review page.
 */
export function InboxUploader() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function upload(file: File) {
    setError(undefined);
    if (!(BILL_FILE_TYPES as readonly string[]).includes(file.type)) return setError("Attach a PDF, JPG or PNG.");
    if (file.size > MAX_BILL_FILE_BYTES) return setError("That file is over 10 MB.");

    setBusy(true);
    try {
      const path = inboxFilePath(file.name, crypto.randomUUID());
      const { error: uploadError } = await createClient()
        .storage.from("bill-files")
        .upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) return setError("The upload failed. Check your connection and try again.");

      const result = await createInboxItem({ path, fileName: file.name, mimeType: file.type, size: file.size });
      if (result.error || !result.id) return setError(result.error ?? "The bill could not be added. Try again.");
      router.push(`/expenses/inbox/${result.id}`);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-base text-ink-700">
        Upload a PDF or photo and it is read for you. You check the details before the bill is created.
      </p>
      <div>
        <Btn variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? "Uploading…" : "Upload a bill file"}
        </Btn>
        <input
          ref={input}
          type="file"
          accept={BILL_FILE_TYPES.join(",")}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </div>
      <Message error={error} />
    </div>
  );
}
