import "server-only";
import { monthRange } from "@/src/domain/expenses";
import { formatDate, formatMonth } from "@/src/domain/format";
import { isOverdue } from "@/src/domain/invoice";
import { addDays, billsReadFrom, chargesNeedingBill, isoWeekKey, missingExpectedVendors, previousMonth } from "@/src/domain/missing-bills";
import { formatMoney } from "@/src/domain/money";
import { sendOnce } from "@/src/email/notify";
import { dailySummary, deadlineWarning, missingBills, monthlySummary, overdueAlert, withNote } from "@/src/email/templates";
import type { Attachment } from "@/src/email/transport";
import { loadInvoicePdfData } from "@/src/pdf/invoice-data";
import { renderInvoicePdf } from "@/src/pdf/invoice-pdf";
import { retryStaleReads } from "@/src/expenses/process-inbox";
import { telnyxDeps } from "@/src/expenses/telnyx";
import { runTelnyxImport } from "@/src/domain/telnyx";
import { createAdminClient } from "@/src/supabase/admin";
import { isDailyDue, isMonthlyDue, isWeeklyDue, localTime, parseClock, parseWeeklySchedule } from "./clock";
import { appUrl, getSettings, INVOICE_FIELDS, peopleWithRoles, toRow, type AppRole } from "./data";
import { fetchRates } from "./rates";
import { exportToSheet } from "./sheet";

// Scheduled work, run every 15 minutes by /api/cron. Each job decides whether
// it is due; sendOnce claims each email in the log before sending, so running
// again, late, or twice at once never sends anything twice.

export type JobResult = { job: string; ok: boolean; detail: string };

/** The admin's note for one kind of email (settings → email wording). */
function note(settings: Record<string, unknown>, type: string) {
  return ((settings.email_wording ?? {}) as Record<string, unknown>)[type];
}

/** This month's draft for every active employee, in their own timezone. */
export async function monthlyDrafts(): Promise<string> {
  const supabase = createAdminClient();
  const employees = await peopleWithRoles(["employee"]);
  const failed: string[] = [];
  for (const e of employees) {
    const { error } = await supabase.rpc("ensure_monthly_draft", { p_employee: e.id });
    if (error) failed.push(`${e.name}: ${error.message}`);
  }
  return failed.length
    ? `${employees.length - failed.length}/${employees.length} ok; ${failed.join("; ")}`
    : `${employees.length} employees have this month's invoice`;
}

/** Once a day, from the CEO's summary time: every invoice not yet marked paid. */
export async function dailySummaries(now: Date): Promise<string> {
  const settings = await getSettings();
  const at = parseClock(settings.daily_summary_time, "08:00");
  const fields = Array.isArray(settings.reminder_fields) ? (settings.reminder_fields as string[]) : ["number", "date", "total"];
  const supabase = createAdminClient();
  const results: string[] = [];

  for (const ceo of await peopleWithRoles(["approver"])) {
    if (!isDailyDue(now, ceo.timezone, at)) continue;

    const { data, error } = await supabase
      .from("invoices")
      .select(INVOICE_FIELDS)
      .in("status", ["submitted", "approved"])
      .order("review_deadline")
      .order("approved_at");
    if (error) throw error;

    // One per local day; no email (but the day is marked done) when everything is paid.
    const today = localTime(now, ceo.timezone).date;
    const status = await sendOnce("daily_summary", ceo.email, [{ invoiceId: null, period: today }], () => {
      if (data.length === 0) return null;
      return {
        to: ceo.email,
        ...withNote(dailySummary({
          recipientName: ceo.name,
          overdue: data.filter((i) => isOverdue(i, now)).map((i) => toRow(i, "deadline", ceo.timezone, now)),
          waiting: data
            .filter((i) => i.status === "submitted" && !isOverdue(i, now))
            .map((i) => toRow(i, "deadline", ceo.timezone, now)),
          toPay: data.filter((i) => i.status === "approved").map((i) => toRow(i, "approved", ceo.timezone, now)),
          fields,
          link: appUrl("/approver"),
        }), note(settings, "daily_summary")),
      };
    });
    results.push(`${ceo.name} (${today}): ${status}${status === "sent" ? ` (${data.length} invoices)` : ""}`);
  }
  return results.join("; ") || "not due";
}

/** 24 hours before an invoice's review deadline, once per submission. */
export async function deadlineWarnings(now: Date): Promise<string> {
  const supabase = createAdminClient();
  const settings = await getSettings();
  const { data, error } = await supabase
    .from("invoices")
    .select(INVOICE_FIELDS)
    .eq("status", "submitted")
    .gt("review_deadline", now.toISOString())
    .lte("review_deadline", new Date(now.getTime() + 24 * 3600 * 1000).toISOString());
  if (error) throw error;
  if (data.length === 0) return "none due";

  const results: string[] = [];
  for (const ceo of await peopleWithRoles(["approver"])) {
    const status = await sendOnce(
      "deadline_warning",
      ceo.email,
      data.map((i) => ({ invoiceId: i.id, period: i.submitted_at ?? "" })),
      (claimed) => ({
        to: ceo.email,
        ...withNote(deadlineWarning({
          recipientName: ceo.name,
          invoices: data.filter((i) => claimed.includes(i.id)).map((i) => toRow(i, "deadline", ceo.timezone, now)),
          link: appUrl("/approver"),
        }), note(settings, "deadline_warning")),
      }),
    );
    results.push(`${ceo.name}: ${status}`);
  }
  return `${data.length} due; ${results.join("; ")}`;
}

/** Once, when the review deadline passes without approval: tell accounts. */
export async function overdueAlerts(now: Date): Promise<string> {
  const supabase = createAdminClient();
  const settings = await getSettings();
  const { data, error } = await supabase
    .from("invoices")
    .select(INVOICE_FIELDS)
    .eq("status", "submitted")
    .lte("review_deadline", now.toISOString());
  if (error) throw error;
  if (data.length === 0) return "none overdue";

  const results: string[] = [];
  for (const person of await peopleWithRoles(["accounts"])) {
    const status = await sendOnce(
      "overdue_alert",
      person.email,
      data.map((i) => ({ invoiceId: i.id, period: i.submitted_at ?? "" })),
      (claimed) => ({
        to: person.email,
        ...withNote(overdueAlert({
          recipientName: person.name,
          invoices: data.filter((i) => claimed.includes(i.id)).map((i) => toRow(i, "deadline", person.timezone, now)),
          link: appUrl("/accounts?status=overdue"),
        }), note(settings, "overdue_alert")),
      }),
    );
    results.push(`${person.name}: ${status}`);
  }
  return `${data.length} overdue; ${results.join("; ")}`;
}

/** Monthly summary to the CEO and accounts (default: 15th, 6:30 PM Sri Lanka time). */
export async function monthlySummaries(now: Date): Promise<string> {
  const settings = await getSettings();
  const cfg = (settings.monthly_summary ?? {}) as { day?: number; time?: string; timezone?: string };
  const tz = cfg.timezone ?? "Asia/Colombo";
  const day = Number(cfg.day) || 15;
  if (!isMonthlyDue(now, tz, day, parseClock(cfg.time, "18:30"))) return "not due";

  const local = localTime(now, tz);
  const roles = (Array.isArray(settings.summary_recipients) ? settings.summary_recipients : ["approver", "accounts"]) as AppRole[];
  const supabase = createAdminClient();

  const { data, error } = await supabase
    .from("invoices")
    .select(INVOICE_FIELDS)
    .eq("month", `${local.month}-01`)
    .neq("status", "draft")
    .order("number");
  if (error) throw error;

  // Each invoice's PDF is attached; made once, and only after a claim succeeds.
  let attachments: Attachment[] | null = null;
  const pdfs = async () => {
    attachments ??= await invoicePdfs(data.map((i) => i.id), tz);
    return attachments;
  };

  const results: string[] = [];
  for (const person of await peopleWithRoles(roles)) {
    const status = await sendOnce("monthly_summary", person.email, [{ invoiceId: null, period: local.month }], async () => ({
      to: person.email,
      attachments: await pdfs(),
      ...withNote(monthlySummary({
        recipientName: person.name,
        month: formatMonth(`${local.month}-01`),
        rows: data.map((i) => toRow(i, "submitted", person.timezone, now)),
        link: appUrl(`/accounts?month=${local.month}`),
      }), note(settings, "monthly_summary")),
    }));
    results.push(`${person.name} (${local.month}): ${status}`);
  }
  return results.join("; ");
}

/**
 * Weekly, on the schedule in settings (default Monday 9:00) in each accounts person's timezone: vendors
 * with a billing cycle that have no bill in their window, and bank charges older than a week with no bill.
 * The ISO week is the claim period, so a late or repeated run sends one email at most.
 */
export async function missingBillAlerts(now: Date): Promise<string> {
  const settings = await getSettings();
  const schedule = parseWeeklySchedule(settings.missing_bills_schedule);
  const due = (await peopleWithRoles(["accounts"])).filter((p) => isWeeklyDue(now, p.timezone, schedule.weekday, schedule.at));
  if (due.length === 0) return "not due";

  const supabase = createAdminClient();
  // Read once for everyone due this run; only the bills and charges depend on each person's date.
  const [vendorRead, currencyRead] = await Promise.all([
    supabase.from("vendors").select("id, name, billing_cycle, created_at").neq("billing_cycle", "none"),
    supabase.from("currencies").select("code, symbol, decimal_places"),
  ]);
  if (vendorRead.error) throw vendorRead.error;
  if (currencyRead.error) throw currencyRead.error;
  const currencies = new Map(currencyRead.data.map((c) => [c.code, c]));

  const results: string[] = [];
  for (const person of due) {
    const local = localTime(now, person.timezone);
    const month = previousMonth(local.date);
    const period = isoWeekKey(local.date);
    const range = monthRange(month)!;

    // Bills for the widest window (12 months back) are read in pages, like charges, so no vendor's window is cut short.
    const billRows = [];
    for (let from = 0; ; from += 1000) {
      const page = await supabase
        .from("bills")
        .select("vendor_id, bill_date, status")
        .gte("bill_date", billsReadFrom(month))
        .lte("bill_date", range.to)
        .order("bill_date")
        .order("id")
        .range(from, from + 999);
      if (page.error) throw page.error;
      billRows.push(...page.data);
      if (page.data.length < 1000) break;
    }

    // Supabase returns at most 1,000 rows per query, so charges are read in pages and their matches are
    // read for just those charges; otherwise matches past the cap would make paid charges look unbilled.
    const chargeRows = [];
    for (let from = 0; ; from += 1000) {
      const page = await supabase
        .from("bank_transactions")
        .select("id, booked_on, description, amount_minor, currency_code, no_bill_reason, payment_id")
        .lt("amount_minor", 0)
        .is("no_bill_reason", null)
        .is("payment_id", null)
        .lte("booked_on", addDays(local.date, -7))
        .order("booked_on")
        .order("id")
        .range(from, from + 999);
      if (page.error) throw page.error;
      chargeRows.push(...page.data);
      if (page.data.length < 1000) break;
    }
    const matchedByCharge = new Map<string, number>();
    for (let i = 0; i < chargeRows.length; i += 100) {
      const matchRead = await supabase
        .from("reconciliation_matches")
        .select("transaction_id, charge_amount_minor")
        .in("transaction_id", chargeRows.slice(i, i + 100).map((c) => c.id));
      if (matchRead.error) throw matchRead.error;
      for (const m of matchRead.data) {
        matchedByCharge.set(m.transaction_id, (matchedByCharge.get(m.transaction_id) ?? 0) + m.charge_amount_minor);
      }
    }

    const vendors = missingExpectedVendors({ vendors: vendorRead.data, bills: billRows, month });
    const charges = chargesNeedingBill({
      charges: chargeRows.map((c) => ({ ...c, matchedMinor: matchedByCharge.get(c.id) ?? 0 })),
      today: local.date,
      minAgeDays: 7,
    });

    // Nothing missing: the claim is kept as "skipped", so this week is done and no email goes out.
    const status = await sendOnce("missing_bills", person.email, [{ invoiceId: null, period }], () => {
      if (vendors.length === 0 && charges.length === 0) return null;
      return {
        to: person.email,
        ...withNote(missingBills({
          recipientName: person.name,
          vendors,
          charges: charges.map((c) => {
            const currency = currencies.get(c.currencyCode);
            return {
              date: formatDate(`${c.bookedOn}T00:00:00Z`, "UTC"),
              description: c.description,
              amount: currency ? formatMoney(c.remainingMinor, currency) : String(c.remainingMinor),
            };
          }),
          link: appUrl("/expenses"),
        }), note(settings, "missing_bills")),
      };
    });
    results.push(`${person.name} (${period}): ${status}${status === "sent" ? ` (${vendors.length} vendors, ${charges.length} charges)` : ""}`);
  }
  return results.join("; ");
}

/** Invoice PDFs as email attachments, named by invoice number. */
async function invoicePdfs(invoiceIds: string[], timeZone: string): Promise<Attachment[]> {
  const supabase = createAdminClient();
  const files: Attachment[] = [];
  for (const id of invoiceIds) {
    const data = await loadInvoicePdfData(supabase, id, timeZone);
    if (!data) continue;
    files.push({
      filename: `${data.invoice.number ?? id}.pdf`,
      contentBase64: Buffer.from(await renderInvoicePdf(data)).toString("base64"),
      contentType: "application/pdf",
    });
  }
  return files;
}

/** Telnyx invoices into the bills inbox: up to two new ones per run. Skipped when TELNYX_API_KEY is not set. */
export async function telnyxInvoices(now: Date): Promise<string> {
  return runTelnyxImport({
    apiKey: process.env.TELNYX_API_KEY,
    importFromEnv: process.env.TELNYX_IMPORT_FROM,
    today: now,
    deps: telnyxDeps,
  });
}

/** Runs every job; one failing job does not stop the others. */
export async function runJobs(now: Date): Promise<JobResult[]> {
  const jobs: [string, () => Promise<string>][] = [
    ["monthly_drafts", () => monthlyDrafts()],
    ["exchange_rates", () => fetchRates(now)],
    ["deadline_warnings", () => deadlineWarnings(now)],
    ["overdue_alerts", () => overdueAlerts(now)],
    ["daily_summary", () => dailySummaries(now)],
    ["monthly_summary", () => monthlySummaries(now)],
    ["missing_bills", () => missingBillAlerts(now)],
    ["sheet_backup", () => exportToSheet(now)],
    ["bill_inbox_reads", () => retryStaleReads(now)],
    ["telnyx_invoices", () => telnyxInvoices(now)],
  ];
  const results: JobResult[] = [];
  for (const [job, run] of jobs) {
    try {
      results.push({ job, ok: true, detail: await run() });
    } catch (err) {
      console.error(`Job ${job} failed`, err);
      results.push({ job, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
