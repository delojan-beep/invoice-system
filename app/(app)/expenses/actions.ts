"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { requireAccess } from "@/src/auth/dal";
import type { AppRole } from "@/src/auth/access";
import { prepareRows } from "@/src/domain/bank-import/prepare";
import { DATE_FORMATS } from "@/src/domain/bank-import/types";
import { BILL_FILE_TYPES, MAX_BILL_FILE_BYTES } from "@/src/domain/expenses";
import { amountMatch } from "@/src/domain/bank-import/matching";
import { baseCurrencyCode } from "@/src/domain/expense-queries";
import { matchAllocation, noBillReasonText } from "@/src/domain/expenses";
import { INBOX_PATH_PATTERN } from "@/src/domain/inbox";
import { readInboxItem } from "@/src/expenses/process-inbox";
import { listCurrencies } from "@/src/domain/staff-queries";
import { parseAmount } from "@/src/domain/money";
import { createClient } from "@/src/supabase/server";

// Every action: check the role again, validate, let the database enforce the rules,
// write the audit event, then refresh the page. Errors come back as text for the form.

export type FormState = { error?: string; message?: string };

const EXPENSE_ROLES: AppRole[] = ["accounts", "admin"];

function fail(error: unknown): FormState {
  return { error: error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error) };
}

function text(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value : "";
}

/** Audit trail entry for a change made outside the reconciliation functions. */
async function logEvent(
  actorId: string,
  action: string,
  ids: { transactionId?: string | null; billId?: string | null },
  detail: Record<string, string | number | boolean | null> = {},
) {
  const supabase = await createClient();
  const { error } = await supabase.from("reconciliation_events").insert({
    actor_id: actorId,
    action,
    transaction_id: ids.transactionId ?? null,
    bill_id: ids.billId ?? null,
    detail,
  });
  if (error) throw error;
}

// --- Reconcile ------------------------------------------------------------

export async function matchCharge(transactionId: string, billId: string): Promise<FormState> {
  await requireAccess(EXPENSE_ROLES);
  const supabase = await createClient();

  const [{ data: charge }, { data: bill }, { data: chargeMatches }, { data: billMatches }] = await Promise.all([
    supabase.from("bank_transactions").select("amount_minor, currency_code, booked_on").eq("id", transactionId).maybeSingle(),
    supabase.from("bills").select("amount_minor, currency_code, status").eq("id", billId).maybeSingle(),
    supabase.from("reconciliation_matches").select("charge_amount_minor").eq("transaction_id", transactionId),
    supabase.from("reconciliation_matches").select("bill_amount_minor").eq("bill_id", billId),
  ]);
  if (!charge || !bill) return { error: "That charge or bill no longer exists. Refresh and try again." };
  if (bill.status === "void") return { error: "A void bill cannot be matched." };

  const chargeLeft = -charge.amount_minor - (chargeMatches ?? []).reduce((s, m) => s + m.charge_amount_minor, 0);
  const billLeft = bill.amount_minor - (billMatches ?? []).reduce((s, m) => s + m.bill_amount_minor, 0);
  if (chargeLeft <= 0 || billLeft <= 0) return { error: "Nothing is left to allocate on one of these. Refresh the page." };

  // Different currencies only match when the converted charge is within 3% of the bill, on the charge date.
  // Without this, a manual pick could mark a large bill paid by a small charge in another currency.
  if (charge.currency_code !== bill.currency_code) {
    const base = await baseCurrencyCode();
    const [{ data: rates, error: rateError }, currencies] = await Promise.all([
      supabase.from("exchange_rates").select("from_currency, rate").eq("rate_date", charge.booked_on).eq("to_currency", base),
      listCurrencies(),
    ]);
    if (rateError) return fail(rateError);
    const ok = amountMatch(
      { id: transactionId, bookedOn: charge.booked_on, description: "", counterparty: null, currencyCode: charge.currency_code, remainingMinor: chargeLeft },
      { id: billId, vendorName: "", aliases: [], billDate: "", dueDate: null, currencyCode: bill.currency_code, remainingMinor: billLeft },
      {
        currencies: Object.fromEntries(currencies.map((c) => [c.code, c.decimal_places])),
        rates: Object.fromEntries([[base, 1], ...(rates ?? []).map((r) => [r.from_currency, Number(r.rate)])]),
      },
    );
    if (!ok) {
      return { error: "These are in different currencies, and the converted amount is not within 3% of the bill (or there is no exchange rate for that day)." };
    }
  }

  const { chargeMinor, billMinor } = matchAllocation(
    { currencyCode: charge.currency_code, remainingMinor: chargeLeft },
    { currencyCode: bill.currency_code, remainingMinor: billLeft },
  );
  const { error } = await supabase.rpc("reconcile_match", {
    p_transaction: transactionId,
    p_bill: billId,
    p_charge_minor: chargeMinor,
    p_bill_minor: billMinor,
  });
  if (error) return fail(error);
  refresh();
  return { message: "Matched" };
}

export async function unmatch(matchId: string): Promise<FormState> {
  await requireAccess(EXPENSE_ROLES);
  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_unmatch", { p_match: matchId });
  if (error) return fail(error);
  refresh();
  return { message: "Unmatched" };
}

export async function markNoBill(transactionId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  await requireAccess(EXPENSE_ROLES);
  const reason = noBillReasonText(text(formData.get("reason")), text(formData.get("detail")));
  if (!reason) return { error: "Choose a reason. For Other, describe it." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_set_no_bill", { p_transaction: transactionId, p_reason: reason });
  if (error) return fail(error);
  refresh();
  return { message: "Marked as no bill needed" };
}

export async function clearNoBill(transactionId: string): Promise<FormState> {
  await requireAccess(EXPENSE_ROLES);
  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_clear_no_bill", { p_transaction: transactionId });
  if (error) return fail(error);
  refresh();
  return { message: "Back in the list" };
}

// --- Bills ----------------------------------------------------------------

/**
 * A vendor is either picked from the list or created here. An existing name is reused, not duplicated.
 * Returns the vendor id, or the error to show.
 */
async function resolveVendor(
  viewerId: string,
  input: { vendorId?: string; newVendor?: string },
): Promise<{ vendorId?: string; error?: string }> {
  const supabase = await createClient();
  let vendorId = input.vendorId || "";
  const newName = (input.newVendor ?? "").trim();
  if (newName) {
    const { data: existing } = await supabase.from("vendors").select("id").ilike("name", newName).maybeSingle();
    if (existing) {
      vendorId = existing.id;
    } else {
      const { data: created, error } = await supabase.from("vendors").insert({ name: newName }).select("id").single();
      if (error) return { error: fail(error).error };
      vendorId = created.id;
      await logEvent(viewerId, "save_vendor", {}, { vendor_id: created.id, name: newName });
    }
  }
  if (!vendorId) return { error: "Choose a vendor, or type the name of a new one" };
  return { vendorId };
}

const billSchema = z.object({
  vendorId: z.union([z.uuid(), z.literal("")]).optional(),
  newVendor: z.string().trim().max(120, "Keep the vendor name under 120 characters").optional(),
  billDate: z.iso.date({ error: "Enter the bill date" }),
  dueDate: z.union([z.iso.date({ error: "Enter a valid due date" }), z.literal("")]).optional(),
  reference: z.string().trim().max(120, "Keep the supplier reference under 120 characters").optional(),
  amount: z.string().trim().min(1, "Enter the amount"),
  currency: z.string().regex(/^[A-Z]{3}$/, "Choose a currency"),
  categoryId: z.union([z.uuid(), z.literal("")]).optional(),
  projectId: z.union([z.uuid(), z.literal("")]).optional(),
  notes: z.string().trim().max(2000, "Keep the notes under 2,000 characters").optional(),
});

export async function saveBill(billId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const parsed = billSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const input = parsed.data;

  const supabase = await createClient();
  const { data: currency } = await supabase
    .from("currencies")
    .select("decimal_places")
    .eq("code", input.currency)
    .maybeSingle();
  if (!currency) return { error: "Choose a currency" };
  const amountMinor = parseAmount(input.amount, currency.decimal_places);
  if (amountMinor === null || amountMinor <= 0) {
    return { error: `Enter the amount as a number, with up to ${currency.decimal_places} decimal places` };
  }

  const vendor = await resolveVendor(viewer.id, input);
  if (vendor.error || !vendor.vendorId) return { error: vendor.error ?? "Choose a vendor" };

  const row = {
    vendor_id: vendor.vendorId,
    category_id: input.categoryId || null,
    // Saving "No project" on an existing bill clears it.
    project_id: input.projectId || null,
    bill_date: input.billDate,
    due_date: input.dueDate || null,
    reference: input.reference || null,
    amount_minor: amountMinor,
    currency_code: input.currency,
    notes: input.notes || null,
  };

  if (billId) {
    const { error } = await supabase.from("bills").update(row).eq("id", billId);
    if (error) return fail(error);
    await logEvent(viewer.id, "update_bill", { billId }, { amount_minor: amountMinor, currency: input.currency });
    refresh();
    return { message: "Saved" };
  }

  const { data: created, error } = await supabase
    .from("bills")
    .insert({ ...row, created_by: viewer.id })
    .select("id")
    .single();
  if (error) return fail(error);
  await logEvent(viewer.id, "create_bill", { billId: created.id }, { amount_minor: amountMinor, currency: input.currency });
  redirect(`/expenses/bills/${created.id}`);
}

export async function setBillVoid(billId: string, makeVoid: boolean): Promise<FormState> {
  await requireAccess(EXPENSE_ROLES);
  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_set_void", { p_bill: billId, p_void: makeVoid });
  if (error) return fail(error);
  refresh();
  return { message: makeVoid ? "Voided" : "Back to unpaid" };
}

const fileSchema = z.object({
  path: z.string().min(1).max(400),
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(BILL_FILE_TYPES),
  size: z.number().int().positive().max(MAX_BILL_FILE_BYTES, "That file is over 10 MB"),
});

/** The browser uploads the file to Storage first, then calls this to record it against the bill. */
export async function recordBillFile(
  billId: string,
  file: { path: string; fileName: string; mimeType: string; size: number },
): Promise<FormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const parsed = fileSchema.safeParse(file);
  const supabase = await createClient();

  if (!parsed.success) {
    await supabase.storage.from("bill-files").remove([file.path]);
    return { error: "Attach a PDF, JPG or PNG up to 10 MB." };
  }
  const { error } = await supabase.from("bill_files").insert({
    bill_id: billId,
    storage_path: parsed.data.path,
    file_name: parsed.data.fileName,
    mime_type: parsed.data.mimeType,
    size_bytes: parsed.data.size,
    uploaded_by: viewer.id,
  });
  if (error) {
    await supabase.storage.from("bill-files").remove([parsed.data.path]);
    return fail(error);
  }
  await logEvent(viewer.id, "add_bill_file", { billId }, { file_name: parsed.data.fileName });
  refresh();
  return { message: "File attached" };
}

export async function removeBillFile(billId: string, fileId: string): Promise<FormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const supabase = await createClient();
  const { data: file } = await supabase.from("bill_files").select("storage_path, file_name").eq("id", fileId).maybeSingle();
  if (!file) return { error: "That file is already removed." };

  const { error } = await supabase.from("bill_files").delete().eq("id", fileId);
  if (error) return fail(error);
  await supabase.storage.from("bill-files").remove([file.storage_path]);
  await logEvent(viewer.id, "remove_bill_file", { billId }, { file_name: file.file_name });
  refresh();
  return { message: "File removed" };
}

// --- Vendors --------------------------------------------------------------

const vendorSchema = z.object({
  name: z.string().trim().min(1, "Enter the vendor name").max(120, "Keep the name under 120 characters"),
  aliases: z.string().max(1000, "Keep the names on statements under 1,000 characters").optional(),
  categoryId: z.union([z.uuid(), z.literal("")]).optional(),
  billingCycle: z.enum(["none", "monthly", "quarterly", "yearly"]),
});

export async function saveVendor(vendorId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const parsed = vendorSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const aliases = (parsed.data.aliases ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
  const row = {
    name: parsed.data.name,
    aliases,
    default_category_id: parsed.data.categoryId || null,
    billing_cycle: parsed.data.billingCycle,
    expected_monthly: parsed.data.billingCycle === "monthly", // kept until the deprecated column is dropped
  };

  const supabase = await createClient();
  const { data, error } = vendorId
    ? await supabase.from("vendors").update(row).eq("id", vendorId).select("id").single()
    : await supabase.from("vendors").insert(row).select("id").single();
  if (error) {
    return error.code === "23505" ? { error: "A vendor with that name already exists." } : fail(error);
  }
  await logEvent(viewer.id, "save_vendor", {}, { vendor_id: data.id, name: row.name });
  refresh();
  return { message: vendorId ? "Saved" : "Vendor added" };
}

// --- Bank accounts and imports -------------------------------------------

const bankAccountSchema = z.object({
  name: z.string().trim().min(1, "Enter a name for this account").max(120),
  currency: z.string().regex(/^[A-Z]{3}$/, "Choose a currency"),
});

export async function saveBankAccount(accountId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const parsed = bankAccountSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const supabase = await createClient();
  const row = { name: parsed.data.name, currency_code: parsed.data.currency };
  const { error } = accountId
    ? await supabase.from("bank_accounts").update(row).eq("id", accountId)
    : await supabase.from("bank_accounts").insert(row);
  if (error) return fail(error);
  await logEvent(viewer.id, "save_bank_account", {}, { name: row.name, currency: row.currency_code });
  refresh();
  return { message: accountId ? "Saved" : "Bank account added" };
}

const rowSchema = z.object({
  source: z.enum(["csv", "pdf"]),
  rowNumber: z.number().int().positive(),
  bookedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().max(1000),
  counterparty: z.string().max(300).nullable(),
  reference: z.string().max(300).nullable(),
  externalId: z.string().max(300).nullable(),
  amountMinor: z.number().int().refine((n) => n !== 0, "An amount cannot be zero"),
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
});
const rowsSchema = z.array(rowSchema).max(10000, "Import at most 10,000 rows at a time");

const mappingSchema = z.object({
  date: z.string().max(200),
  description: z.string().max(200),
  amount: z.string().max(200).optional(),
  moneyOut: z.string().max(200).optional(),
  moneyIn: z.string().max(200).optional(),
  currency: z.string().max(200).optional(),
  reference: z.string().max(200).optional(),
  externalId: z.string().max(200).optional(),
  counterparty: z.string().max(200).optional(),
  dateFormat: z.enum(DATE_FORMATS),
  decimalSeparator: z.enum([".", ","]),
  flipSign: z.boolean(),
});

async function transferRefs() {
  const supabase = await createClient();
  const { data, error } = await supabase.from("payments").select("id, wise_transfer_id").not("wise_transfer_id", "is", null);
  if (error) throw error;
  return data.map((p) => ({ paymentId: p.id, wiseTransferId: p.wise_transfer_id ?? "" }));
}

export type ImportCounts = { newRows: number; duplicateRows: number; flaggedRows: number };

/** Counts what an import would add, without writing anything. */
export async function previewBankImport(accountId: string, rows: unknown): Promise<FormState & { counts?: ImportCounts }> {
  await requireAccess(EXPENSE_ROLES);
  const parsed = rowsSchema.safeParse(rows);
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const supabase = await createClient();
  const prepared = prepareRows(parsed.data, await transferRefs());
  const keys = [...new Set(prepared.map((r) => r.dedupeKey))];

  const existing = new Set<string>();
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await supabase
      .from("bank_transactions")
      .select("dedupe_key")
      .eq("bank_account_id", accountId)
      .in("dedupe_key", keys.slice(i, i + 200));
    if (error) return fail(error);
    for (const r of data) existing.add(r.dedupe_key);
  }

  const seen = new Set<string>();
  const counts: ImportCounts = { newRows: 0, duplicateRows: 0, flaggedRows: 0 };
  for (const row of prepared) {
    if (existing.has(row.dedupeKey) || seen.has(row.dedupeKey)) {
      counts.duplicateRows++;
      continue;
    }
    seen.add(row.dedupeKey);
    counts.newRows++;
    if (row.paymentId) counts.flaggedRows++;
  }
  return { counts };
}

export async function commitBankImport(
  accountId: string,
  fileName: string,
  rows: unknown,
  mapping: unknown,
): Promise<FormState> {
  await requireAccess(EXPENSE_ROLES);
  const parsed = rowsSchema.safeParse(rows);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const mappingParsed = mappingSchema.safeParse(mapping);
  if (!mappingParsed.success) return { error: "The column mapping is incomplete. Go back and check it." };
  if (parsed.data.length === 0) return { error: "There are no valid rows to import." };

  const prepared = prepareRows(parsed.data, await transferRefs());
  const payload = prepared.map((r) => ({
    booked_on: r.bookedOn,
    description: r.description,
    counterparty: r.counterparty,
    reference: r.reference,
    external_id: r.externalId,
    amount_minor: r.amountMinor,
    currency_code: r.currencyCode,
    dedupe_key: r.dedupeKey,
    no_bill_reason: r.noBillReason,
    payment_id: r.paymentId,
  }));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reconcile_import", {
    p_bank_account: accountId,
    p_file_name: fileName.slice(0, 255),
    p_source: parsed.data[0].source,
    p_rows: payload,
    // A PDF's columns come from the reader, not the bank's CSV, so they are not saved over the
    // account's CSV mapping; the database keeps the saved mapping when this is null.
    p_mapping: parsed.data[0].source === "pdf" ? null : mappingParsed.data,
  });
  if (error) return fail(error);
  refresh();

  const result = data as { rows_imported: number; rows_duplicate: number; rows_auto_flagged: number };
  return {
    message: `Imported ${result.rows_imported} new row${result.rows_imported === 1 ? "" : "s"}. ${result.rows_duplicate} already in the books, ${result.rows_auto_flagged} marked as employee payouts.`,
  };
}


/** The manual "find a bill" picker: the bill comes from the form, the rules are the same as one-click Match. */
export async function matchChargeToBill(transactionId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const billId = text(formData.get("bill"));
  if (!z.uuid().safeParse(billId).success) return { error: "Choose a bill to match" };
  return matchCharge(transactionId, billId);
}

// --- Bills inbox ----------------------------------------------------------

const inboxFileSchema = z.object({
  path: z.string().regex(INBOX_PATH_PATTERN, "That file path is not allowed"),
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(BILL_FILE_TYPES),
  size: z.number().int().positive().max(MAX_BILL_FILE_BYTES, "That file is over 10 MB"),
});

/**
 * The browser uploads the file to inbox/ first (as with bill files), then this records it and
 * starts reading it in the background. The page then waits for the reading to finish.
 */
export async function createInboxItem(file: {
  path: string;
  fileName: string;
  mimeType: string;
  size: number;
}): Promise<{ id?: string; error?: string }> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const parsed = inboxFileSchema.safeParse(file);
  const supabase = await createClient();

  if (!parsed.success) {
    if (INBOX_PATH_PATTERN.test(file.path)) await supabase.storage.from("bill-files").remove([file.path]);
    return { error: "Attach a PDF, JPG or PNG up to 10 MB." };
  }
  const { data, error } = await supabase
    .from("bill_inbox")
    .insert({
      source: "upload",
      status: "reading",
      storage_path: parsed.data.path,
      file_name: parsed.data.fileName,
      mime_type: parsed.data.mimeType,
      size_bytes: parsed.data.size,
      created_by: viewer.id,
    })
    .select("id")
    .single();
  if (error) {
    await supabase.storage.from("bill-files").remove([parsed.data.path]);
    return { error: fail(error).error };
  }

  const id = data.id;
  after(() => readInboxItem(id).catch((err) => console.error(`Reading inbox item ${id} failed`, err)));
  return { id };
}

/**
 * Creates the bill from an inbox item, once. The database locks the item and links its file;
 * the vendor and the amount are checked here first.
 */
export async function confirmInboxItem(inboxId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const viewer = await requireAccess(EXPENSE_ROLES);
  const parsed = billSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const input = parsed.data;

  const supabase = await createClient();
  const { data: currency } = await supabase
    .from("currencies")
    .select("decimal_places")
    .eq("code", input.currency)
    .maybeSingle();
  if (!currency) return { error: "Choose a currency" };
  const amountMinor = parseAmount(input.amount, currency.decimal_places);
  if (amountMinor === null || amountMinor <= 0) {
    return { error: `Enter the amount as a number, with up to ${currency.decimal_places} decimal places` };
  }

  const vendor = await resolveVendor(viewer.id, input);
  if (vendor.error || !vendor.vendorId) return { error: vendor.error ?? "Choose a vendor" };

  const { data: billId, error } = await supabase.rpc("confirm_bill_inbox", {
    p_inbox: inboxId,
    p_vendor: vendor.vendorId,
    p_bill_date: input.billDate,
    p_due_date: input.dueDate || undefined,
    p_reference: input.reference || undefined,
    p_amount_minor: amountMinor,
    p_currency: input.currency,
    p_category: input.categoryId || undefined,
    p_notes: input.notes || undefined,
    p_project: input.projectId || undefined,
  });
  if (error) return fail(error);
  redirect(`/expenses/bills/${billId}`);
}

/** Sets an item aside without making a bill. Its file stays in Storage. */
export async function discardInboxItem(inboxId: string): Promise<FormState> {
  await requireAccess(EXPENSE_ROLES);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("bill_inbox")
    .update({ status: "discarded" })
    .eq("id", inboxId)
    .in("status", ["ready", "failed"])
    .select("id")
    .maybeSingle();
  if (error) return fail(error);
  if (!data) return { error: "This item is still being read, or it is already done." };
  redirect("/expenses/inbox");
}
