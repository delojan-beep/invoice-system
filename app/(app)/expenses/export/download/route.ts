import { NextResponse, type NextRequest } from "next/server";
import { decideAccess } from "@/src/auth/access";
import { getViewer } from "@/src/auth/dal";
import { minorToDecimal, toCsv, type Cell } from "@/src/domain/csv";
import { BILL_STATUS_LABELS } from "@/src/domain/expenses";
import { listCurrencies } from "@/src/domain/staff-queries";
import { createClient } from "@/src/supabase/server";

// CSV of bank transactions and bills in a date range, with their match status.
// Matches are read in full so a charge shows the bills it paid even when the bill is dated outside the range.
export async function GET(request: NextRequest) {
  const viewer = await getViewer();
  const decision = decideAccess(viewer, ["accounts", "admin"]);
  if (decision === "forbidden") return new NextResponse("Forbidden", { status: 403 });
  if (decision !== "ok") return NextResponse.redirect(new URL("/", request.url));

  const from = request.nextUrl.searchParams.get("from") ?? "";
  const to = request.nextUrl.searchParams.get("to") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    return new NextResponse("Choose a valid date range", { status: 400 });
  }

  const supabase = await createClient();
  const [transactions, bills, matches, currencies] = await Promise.all([
    supabase.from("bank_transactions").select("id, booked_on, description, reference, amount_minor, currency_code, no_bill_reason"),
    supabase.from("bills").select("id, bill_date, reference, amount_minor, currency_code, status, notes, vendor:vendors(name), category:expense_categories(name), project:projects(name)"),
    supabase.from("reconciliation_matches").select("transaction_id, bill_id, charge_amount_minor, bill_amount_minor"),
    listCurrencies(),
  ]);
  for (const result of [transactions, bills, matches]) if (result.error) throw result.error;

  const places = (code: string) => currencies.find((c) => c.code === code)?.decimal_places ?? 2;
  const txById = new Map(transactions.data!.map((t) => [t.id, t]));
  const billById = new Map(bills.data!.map((b) => [b.id, b]));
  const billLabel = (id: string) => {
    const b = billById.get(id);
    return b ? `${b.vendor?.name ?? "Unknown vendor"}${b.reference ? ` ${b.reference}` : ""} (${b.bill_date}, ${b.currency_code} ${minorToDecimal(b.amount_minor, places(b.currency_code))})` : id;
  };
  const txLabel = (id: string) => {
    const t = txById.get(id);
    return t ? `${t.booked_on} ${t.description} (${t.currency_code} ${minorToDecimal(-t.amount_minor, places(t.currency_code))})` : id;
  };
  const inRange = (day: string) => day >= from && day <= to;

  const header: Cell[] = [
    "Type", "Date", "Vendor", "Description", "Reference", "Category", "Amount", "Currency",
    "Match status", "Matched to", "No bill needed reason", "Project",
  ];

  const rows: Cell[][] = [];
  for (const t of transactions.data!) {
    if (!inRange(t.booked_on)) continue;
    const mine = matches.data!.filter((m) => m.transaction_id === t.id);
    const allocated = mine.reduce((sum, m) => sum + m.charge_amount_minor, 0);
    const billsPaid = mine.map((m) => billById.get(m.bill_id)).filter((b) => b !== undefined);
    const unique = (values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => !!v))].join("; ");
    const status =
      t.amount_minor >= 0 ? "Not applicable (money in)"
      : t.no_bill_reason ? "No bill needed"
      : allocated === 0 ? "Unmatched"
      : allocated >= -t.amount_minor ? "Matched"
      : "Partly matched";
    const d = places(t.currency_code);
    rows.push([
      "Bank transaction", t.booked_on,
      unique(billsPaid.map((b) => b?.vendor?.name)),
      t.description, t.reference ?? "",
      unique(billsPaid.map((b) => b?.category?.name)),
      minorToDecimal(t.amount_minor, d), t.currency_code,
      status,
      mine.map((m) => billLabel(m.bill_id)).join("; "),
      t.no_bill_reason ?? "",
      unique(billsPaid.map((b) => b?.project?.name)),
    ]);
  }

  for (const b of bills.data!) {
    if (!inRange(b.bill_date)) continue;
    const mine = matches.data!.filter((m) => m.bill_id === b.id);
    const d = places(b.currency_code);
    rows.push([
      "Bill", b.bill_date,
      b.vendor?.name ?? "",
      b.notes ?? "", b.reference ?? "",
      b.category?.name ?? "",
      minorToDecimal(b.amount_minor, d), b.currency_code,
      BILL_STATUS_LABELS[b.status],
      mine.map((m) => txLabel(m.transaction_id)).join("; "),
      "",
      b.project?.name ?? "",
    ]);
  }

  rows.sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  return new NextResponse(toCsv([header, ...rows]), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="expenses-${from}-to-${to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
