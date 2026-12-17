import { after } from "next/server";
import { z } from "zod";
import { ingestInboundEmail, verifyWebhook } from "@/src/domain/inbound-email";
import { inboundEmailDeps } from "@/src/expenses/inbound-email";
import { readInboxItem } from "@/src/expenses/process-inbox";

// Resend calls this when an email arrives at the bills address (webhook event email.received).
// The signature is checked before anything else. A sender that is not on the allowlist is logged
// and answered with 200 (so Resend does not retry); an email whose sender authentication failed is
// refused the same way. A failure to store is answered with 500 so it does.
export const maxDuration = 300; // Vercel Hobby maximum; reading a bill with Gemini can take over a minute.

const emailReceived = z.object({
  type: z.literal("email.received"),
  data: z.object({
    email_id: z.string().min(1),
    from: z.string().min(1),
    subject: z.string().nullable().optional(),
    message_id: z.string().nullable().optional(),
  }),
});

export async function POST(request: Request) {
  const body = await request.text();
  const verdict = verifyWebhook({
    id: request.headers.get("svix-id"),
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
    body,
    secret: process.env.RESEND_WEBHOOK_SECRET,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (!verdict.ok) {
    console.warn(`Inbound email refused: ${verdict.reason}`);
    return new Response("Unauthorized", { status: 401 });
  }

  let json: { type?: unknown };
  try {
    json = JSON.parse(body) as { type?: unknown };
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (json.type !== "email.received") return Response.json({ ignored: String(json.type ?? "") });

  const parsed = emailReceived.safeParse(json);
  if (!parsed.success) return new Response("Bad request", { status: 400 });
  const data = parsed.data.data;

  try {
    const result = await ingestInboundEmail(inboundEmailDeps(), {
      emailId: data.email_id,
      from: data.from,
      subject: data.subject ?? null,
      messageId: data.message_id ?? null,
    });

    if (result.outcome === "rejected") {
      console.log(JSON.stringify({ inbound: "rejected", sender: result.sender, reason: "not on the allowlist" }));
      return Response.json({ ok: true, accepted: false });
    }

    if (result.outcome === "refused") {
      console.log(
        JSON.stringify({
          inbound: "refused",
          sender: result.sender,
          reason: result.reason,
          verdict: result.verdict,
          email_id: data.email_id,
        }),
      );
      return Response.json({ ok: true, accepted: false });
    }

    console.log(
      JSON.stringify({
        inbound: "accepted",
        email_id: data.email_id,
        verdict: result.verdict,
        rows: result.inboxIds.length,
        body_row: result.bodyRow,
        already_stored: result.alreadyStored,
        skipped_type: result.skippedType,
        skipped_size: result.skippedSize,
        no_content: result.noContent,
      }),
    );

    // Reading starts after the answer; cron picks up anything that does not finish.
    const ids = result.inboxIds;
    after(async () => {
      for (const id of ids) {
        await readInboxItem(id).catch((err) => console.error(`Reading inbox item ${id} failed`, err));
      }
    });
    return Response.json({ ok: true, accepted: true, rows: ids.length });
  } catch (err) {
    console.error("Inbound email could not be stored; Resend will retry", err);
    return new Response("Could not store the email", { status: 500 });
  }
}
