import "server-only";
import { createClient } from "@/src/supabase/server";
import { suggestBills, type MatchBill, type MatchCharge, type Suggestion } from "./bank-import/matching";
import { monthRange, type BillStatus } from "./expenses";
import { billsReadFrom, missingExpectedVendors } from "./missing-bills";
import { listCurrencies } from "./staff-queries";

// Reads for the Expenses pages. They run with the viewer's own session, so row-level security
// (accounts and admin only) still decides what comes back. Callers check the role first.

/** Matches are read in full: the books are small (one company, a few statements a month). */
async function allMatches() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("reconciliation_matches")
    .select("id, transaction_id, bill_id, charge_amount_minor, bill_amount_minor");
  if (error) throw error;
  return data;
}

export async function baseCurrencyCode(): Promise<string> {
  const supabase = await createClient();
  const { data } = await supabase.from("settings").select("value").eq("key", "base_currency").maybeSingle();
  return typeof data?.value === "string" ? data.value : "CAD";
}

export async function listBankAccounts() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("bank_accounts")
    .select("id, name, currency_code, csv_mapping")
    .order("name");
  if (error) throw error;
  return data;
}

export async function listCategories() {
  const supabase = await createClient();
  const { data, error } = await supabase.from("expense_categories").select("id, name").order("name");
  if (error) throw error;
  return data;
}

export type ReconcileCharge = {
  id: string;
  bookedOn: string;
  description: string;
  counterparty: string | null;
  bankAccountName: string;
  currencyCode: string;
  /** Money out, as a positive number of minor units. */
  amountMinor: number;
  remainingMinor: number;
  suggestions: Suggestion[];
};

export type ReconcileBill = {
  id: string;
  vendorName: string;
  reference: string | null;
  billDate: string;
  dueDate: string | null;
  currencyCode: string;
  amountMinor: number;
  remainingMinor: number;
  status: BillStatus;
};

/** Charges that still need a bill, with suggested bills, and the bills that are not paid yet. */
export async function loadReconcile(filters: { account?: string; month?: string }) {
  const supabase = await createClient();
  const range = filters.month ? monthRange(filters.month) : null;

  let chargeQuery = supabase
    .from("bank_transactions")
    .select("id, booked_on, description, counterparty, amount_minor, currency_code, bank_account:bank_accounts(name)")
    .lt("amount_minor", 0)
    .is("no_bill_reason", null)
    .order("booked_on", { ascending: false });
  if (filters.account) chargeQuery = chargeQuery.eq("bank_account_id", filters.account);
  if (range) chargeQuery = chargeQuery.gte("booked_on", range.from).lte("booked_on", range.to);

  const [{ data: charges, error: chargeError }, { data: bills, error: billError }, matches, currencies, base] =
    await Promise.all([
      chargeQuery,
      supabase
        .from("bills")
        .select("id, vendor_id, bill_date, due_date, reference, amount_minor, currency_code, status, vendor:vendors(name, aliases)")
        .eq("status", "unpaid")
        .order("bill_date", { ascending: false }),
      allMatches(),
      listCurrencies(),
      baseCurrencyCode(),
    ]);
  if (chargeError) throw chargeError;
  if (billError) throw billError;

  const chargeUsed = new Map<string, number>();
  const billUsed = new Map<string, number>();
  for (const m of matches) {
    chargeUsed.set(m.transaction_id, (chargeUsed.get(m.transaction_id) ?? 0) + m.charge_amount_minor);
    billUsed.set(m.bill_id, (billUsed.get(m.bill_id) ?? 0) + m.bill_amount_minor);
  }

  const places = Object.fromEntries(currencies.map((c) => [c.code, c.decimal_places]));

  const billRows: ReconcileBill[] = bills.map((b) => ({
    id: b.id,
    vendorName: b.vendor?.name ?? "Unknown vendor",
    reference: b.reference,
    billDate: b.bill_date,
    dueDate: b.due_date,
    currencyCode: b.currency_code,
    amountMinor: b.amount_minor,
    remainingMinor: b.amount_minor - (billUsed.get(b.id) ?? 0),
    status: b.status,
  }));
  const matchBills: MatchBill[] = bills
    .map((b, i) => ({
      id: b.id,
      vendorName: b.vendor?.name ?? "",
      aliases: b.vendor?.aliases ?? [],
      billDate: b.bill_date,
      dueDate: b.due_date,
      currencyCode: b.currency_code,
      remainingMinor: billRows[i].remainingMinor,
    }))
    .filter((b) => b.remainingMinor > 0);

  // Exchange rates on each charge date, into the base currency (base = 1).
  const dates = [...new Set(charges.map((c) => c.booked_on))];
  const ratesByDate = new Map<string, Record<string, number>>();
  for (let i = 0; i < dates.length; i += 100) {
    const { data: rates, error } = await supabase
      .from("exchange_rates")
      .select("rate_date, from_currency, rate")
      .eq("to_currency", base)
      .in("rate_date", dates.slice(i, i + 100));
    if (error) throw error;
    for (const r of rates) {
      const perDate = ratesByDate.get(r.rate_date) ?? { [base]: 1 };
      perDate[r.from_currency] = Number(r.rate);
      ratesByDate.set(r.rate_date, perDate);
    }
  }

  const chargeRows: ReconcileCharge[] = [];
  for (const c of charges) {
    const amountMinor = -c.amount_minor;
    const remainingMinor = amountMinor - (chargeUsed.get(c.id) ?? 0);
    if (remainingMinor <= 0) continue;

    const matchCharge: MatchCharge = {
      id: c.id,
      bookedOn: c.booked_on,
      description: c.description,
      counterparty: c.counterparty,
      currencyCode: c.currency_code,
      remainingMinor,
    };
    chargeRows.push({
      id: c.id,
      bookedOn: c.booked_on,
      description: c.description,
      counterparty: c.counterparty,
      bankAccountName: c.bank_account?.name ?? "",
      currencyCode: c.currency_code,
      amountMinor,
      remainingMinor,
      suggestions: suggestBills(matchCharge, matchBills, {
        currencies: places,
        rates: ratesByDate.get(c.booked_on) ?? { [base]: 1 },
      }),
    });
  }

  // Money out only. Incoming payments marked as transfers are handled on the Cash flow page.
  let noBillQuery = supabase
    .from("bank_transactions")
    .select("id, booked_on, description, amount_minor, currency_code, no_bill_reason, bank_account:bank_accounts(name)")
    .not("no_bill_reason", "is", null)
    .lt("amount_minor", 0)
    .order("booked_on", { ascending: false })
    .limit(100);
  if (filters.account) noBillQuery = noBillQuery.eq("bank_account_id", filters.account);
  const { data: noBill, error: noBillError } = await noBillQuery;
  if (noBillError) throw noBillError;

  return {
    charges: chargeRows,
    bills: billRows,
    base,
    noBill: noBill.map((n) => ({
      id: n.id,
      bookedOn: n.booked_on,
      description: n.description,
      bankAccountName: n.bank_account?.name ?? "",
      currencyCode: n.currency_code,
      amountMinor: -n.amount_minor,
      reason: n.no_bill_reason ?? "",
    })),
  };
}

/** Vendors with a billing cycle that have no bill in their window ending in `month` ("2026-11"). */
export async function listMissingVendors(month: string) {
  const range = monthRange(month);
  if (!range) return [];
  const supabase = await createClient();
  const vendorRead = await supabase.from("vendors").select("id, name, billing_cycle, created_at").neq("billing_cycle", "none");
  if (vendorRead.error) throw vendorRead.error;

  // Bills for the widest window (12 months back) are read in pages, so no vendor's window is cut short.
  const bills = [];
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
    bills.push(...page.data);
    if (page.data.length < 1000) break;
  }
  return missingExpectedVendors({ vendors: vendorRead.data, bills, month });
}

/** Every project, archived ones included, by name. */
export async function listAllProjects() {
  const supabase = await createClient();
  const { data, error } = await supabase.from("projects").select("id, name, archived_at").order("name");
  if (error) throw error;
  return data;
}

export async function listVendors() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("vendors")
    .select("id, name, aliases, billing_cycle, default_category_id, category:expense_categories(name)")
    .order("name");
  if (error) throw error;
  return data;
}

/** `project` is a project id, or "none" for bills without a project. */
export async function listBillsWithTotals(filters: { status?: BillStatus; vendor?: string; project?: string }) {
  const supabase = await createClient();
  let query = supabase
    .from("bills")
    .select("id, bill_date, due_date, reference, amount_minor, currency_code, status, vendor_id, vendor:vendors(name), category:expense_categories(name), project:projects(name)")
    .order("bill_date", { ascending: false })
    .limit(500);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.vendor) query = query.eq("vendor_id", filters.vendor);
  if (filters.project === "none") query = query.is("project_id", null);
  else if (filters.project) query = query.eq("project_id", filters.project);
  const [{ data: bills, error }, matches] = await Promise.all([query, allMatches()]);
  if (error) throw error;

  const billUsed = new Map<string, number>();
  for (const m of matches) billUsed.set(m.bill_id, (billUsed.get(m.bill_id) ?? 0) + m.bill_amount_minor);
  return bills.map((b) => ({ ...b, paid_minor: billUsed.get(b.id) ?? 0 }));
}

export async function getBill(id: string) {
  const supabase = await createClient();
  const { data: bill, error } = await supabase
    .from("bills")
    .select("*, vendor:vendors(id, name), category:expense_categories(id, name), project:projects(id, name, archived_at)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!bill) return null;

  const [{ data: files, error: fileError }, { data: matches, error: matchError }] = await Promise.all([
    supabase.from("bill_files").select("id, file_name, mime_type, size_bytes, storage_path, created_at").eq("bill_id", id).order("created_at"),
    supabase
      .from("reconciliation_matches")
      .select("id, charge_amount_minor, bill_amount_minor, created_at, transaction:bank_transactions(id, booked_on, description, amount_minor, currency_code, bank_account:bank_accounts(name))")
      .eq("bill_id", id)
      .order("created_at"),
  ]);
  if (fileError) throw fileError;
  if (matchError) throw matchError;
  return { bill, files, matches };
}

export async function listBankAccountsWithImports() {
  const supabase = await createClient();
  const [accounts, imports] = await Promise.all([
    listBankAccounts(),
    supabase
      .from("bank_imports")
      .select("id, bank_account_id, source, file_name, rows_total, rows_imported, rows_duplicate, rows_auto_flagged, created_at, bank_account:bank_accounts(name)")
      .order("created_at", { ascending: false })
      .limit(50),
  ]);
  if (imports.error) throw imports.error;
  return { accounts, imports: imports.data };
}

// --- Bills inbox -----------------------------------------------------------

export async function listInbox() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("bill_inbox")
    .select("id, source, status, file_name, email_from, email_subject, vendor_name, bill_date, amount_minor, currency_code, error, bill_id, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return data;
}

export async function getInboxItem(id: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.from("bill_inbox").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

/** Bills with the same vendor, amount and currency. The reference is compared in findDuplicateBill (domain/inbox.ts). */
export async function listBillsForDuplicateCheck(vendorId: string, amountMinor: number, currencyCode: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("bills")
    .select("id, vendor_id, reference, amount_minor, currency_code, status")
    .eq("vendor_id", vendorId)
    .eq("amount_minor", amountMinor)
    .eq("currency_code", currencyCode);
  if (error) throw error;
  return data;
}
