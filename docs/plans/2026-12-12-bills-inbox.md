# Bills inbox: auto-read and email-in (plan)

Status: draft, waiting for approval. Date: 2026-12-12. Branch: `bills-inbox`, from `main`.

This replaces phases 4 and 5 of `2026-12-12-breezz-expenses.md`, moved up because the cofounder's priority is having every bill (Telnyx, Meta and others) in one place.

## Worked example

1. Telnyx emails its November invoice PDF to `delojan@…`.
2. You forward it to the app's bills address, `bills@<id>.resend.app`.
3. Within about a minute, a new item appears under **Expenses → Inbox** with these fields already read: vendor *Telnyx*, date *1 Nov*, amount *412.80 USD*, and reference *INV-88213*.
4. Accounts checks the fields, fixes any that are wrong, and clicks **Create bill**. The bill and its PDF go into **Bills**, ready to match against the card charge.

Uploading a PDF or photo on **Bills → New** follows the same path from step 3 onwards.

## Why an inbox and not draft bills

A bill needs a vendor and an amount (`not null` in the database). A forwarded email has neither until it has been read and checked. A separate inbox table keeps the existing `bills` rules intact, and nothing reaches **Bills** without a person confirming it.

## Part A: auto-read (about 1 day)

**Database** (new migration, accounts and admin only, pgTAP tests):

- `bill_inbox` table with these columns:
  - source: `upload` or `email`
  - status: `reading`, `ready`, `failed`, `confirmed` or `discarded`
  - the file: storage path, name, type, size
  - the email details: sender, subject, message ID, and the plain-text body when there's no attachment
  - the fields the reader found: vendor name, bill date, due date, reference, amount, currency
  - an error message, and a link to the bill once it's created
- Files go in the existing private bills storage bucket, under an `inbox/` folder.

**Reading:**

- One Gemini API call per document, through the official `@google/genai` package, which is a **new dependency**.
- Model: Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`; changed from `gemini-3.8-flash` on 2026-12-16 because the free tier took 1-2 minutes per call there), set as one constant in `src/domain/bill-reading.ts`. Structured JSON output (`responseJsonSchema`).
- The PDF or image is sent as-is.
- The answer comes back in a fixed format: vendor, dates, reference, amount and currency. It is checked against a zod schema.
- The vendor name the reader finds is matched against existing vendors and their aliases. If none matches, the form offers "create vendor *Telnyx*".
- **Duplicate check:** a warning shows when a bill with the same vendor, reference and amount already exists.

**Screens** (Ledger components, no new theme):

- **Expenses → Inbox:**
  - The list shows each item's status: Reading…, Ready to check, Couldn't read, Done.
  - Each item opens a review page with the file preview beside a pre-filled bill form.
  - The page has two actions: **Create bill** and **Discard**.
- **Bills → New:** an upload box puts the file into the inbox. Typing a bill in by hand still works.

**Cost:** about 0.5 US cents per bill. This is my estimate from list prices ($0.75 per million input tokens and $3.75 per million output tokens, through 31 Dec 2026; the price doubles from 1 Jan 2027), not a measured figure. It will be checked on the first real bills.

## Part B: email-in (about 1 day; needs Part A)

**Address:** Resend gives every account a receiving address on `<id>.resend.app`, so **no DNS change is needed** to start. A custom address such as `bills@bills.qnetwork.ai` can come later with one extra MX record on a subdomain, which leaves company email untouched.

**How it works:**

1. Resend calls a new route, `/api/inbound-email`, when mail arrives.
2. The route **verifies the webhook signature** and rejects anything unsigned. Resend signs with Svix: the headers are `svix-id`, `svix-timestamp` and `svix-signature`. The 5-minute window is Svix's usual tolerance, not a Resend rule.
3. **Sender allowlist:** only mail from addresses on a list kept in **Settings** is accepted. The list starts with the accounts and admin users. Everything else is logged and dropped.
4. Resend's webhook carries no file contents or body: the route calls `GET /emails/receiving/{id}` for the text and HTML, and `GET /emails/receiving/{id}/attachments` for the download links (valid for one hour, so each file is downloaded straight away). The route fetches each PDF or image attachment through Resend's attachments API right away, because the download links expire, and creates one inbox item per attachment.
5. **No attachment:** some services send the bill as the email body. The body text is read instead and kept with the item. The bill is created without a file, and the inbox keeps the text.
6. **Same email twice:** the message ID is unique, so a re-delivered email doesn't create a second item.
7. The reading runs after the route has answered Resend, within Vercel Hobby's 5-minute function limit. The existing `/api/cron` job retries any item stuck in `reading`.

**Setup you do:**

- In Resend: turn on receiving, copy the address, and add a webhook for `email.received` that points at the live site.
- Two new environment variables, set in Vercel and in `.env.local`: `GEMINI_API_KEY` and `RESEND_WEBHOOK_SECRET`.

## Later, not in this plan

- **Telnyx direct pull:** Telnyx has an invoices API (`GET /v2/invoices`, with a download link). A monthly job could fetch invoices with no forwarding at all.
- **Meta:** not checked yet. Ad accounts paid by card usually get emailed receipts, which Part B already covers.

## Needs your approval

1. **A new dependency:** `@google/genai`.
2. **A new paid service:** the Gemini API, at about 0.5 US cents per bill (estimate: $0.75 per 1M input and $3.75 per 1M output tokens, through 31 Dec 2026; the price doubles from 1 Jan 2027), using your Gemini API key.
3. **A navigation change:** a new **Inbox** item under Expenses.

## How it will be tested

- Unit tests:
  - checking the reader's answer against the schema, using recorded sample responses with no live calls
  - webhook signature check, with a valid signature, a bad one and an old one
  - sender allowlist
  - vendor and alias matching
  - duplicate warning
- pgTAP tests: only accounts and admin can see the inbox.
- One live check with a real Telnyx invoice PDF, forwarded to the address, once the key and webhook are set up.
- A browser check at 375, 768 and 1440 px in light and dark mode, plus a keyboard walk through the inbox review.
