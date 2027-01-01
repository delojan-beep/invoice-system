import { NextResponse, type NextRequest } from "next/server";
import { decideAccess } from "@/src/auth/access";
import { getViewer } from "@/src/auth/dal";
import { loadCashFlow } from "@/src/domain/cash-flow-queries";
import { minorToDecimal, toCsv, type Cell } from "@/src/domain/csv";
import { parsePeriod } from "@/src/domain/spend";

// CSV of the cash flow for a period and bank account: a total row, one row per month, one row per breakdown line and
// one row per unconverted bank row, in its own currency. Amounts are in the base currency, except unconverted rows.
export async function GET(request: NextRequest) {
  const viewer = await getViewer();
  const decision = decideAccess(viewer, ["accounts", "admin"]);
  if (decision === "forbidden") return new NextResponse("Forbidden", { status: 403 });
  if (decision !== "ok") return NextResponse.redirect(new URL("/", request.url));

  const period = parsePeriod(request.nextUrl.searchParams.get("from"), request.nextUrl.searchParams.get("to"), new Date());
  const { summary, base, currencies } = await loadCashFlow(period, request.nextUrl.searchParams.get("account"));
  const places = base.decimal_places;
  const { totals } = summary;
  const rowCount = summary.months.reduce((sum, m) => sum + m.rowCount, 0);

  const header: Cell[] = ["section", "name", "money_in", "money_out", "difference", "currency", "items"];
  const rows: Cell[][] = [
    ["total", "Total", minorToDecimal(totals.inMinor, places), minorToDecimal(totals.outMinor, places), minorToDecimal(totals.differenceMinor, places), base.code, rowCount],
    ...summary.months.map((m) => [
      "month",
      m.month,
      minorToDecimal(m.inMinor, places),
      minorToDecimal(m.outMinor, places),
      minorToDecimal(m.differenceMinor, places),
      base.code,
      m.rowCount,
    ]),
    ...summary.inLines.map((l) => ["breakdown_in", l.label, minorToDecimal(l.totalMinor, places), "", "", base.code, l.itemCount]),
    ...summary.outLines.map((l) => ["breakdown_out", l.label, "", minorToDecimal(l.totalMinor, places), "", base.code, l.itemCount]),
    ...summary.unconverted.map((u) => {
      const currency = currencies.find((c) => c.code === u.currencyCode);
      const amount = minorToDecimal(Math.abs(u.amountMinor), currency?.decimal_places ?? 2);
      const label = `${u.description} (${u.bookedOn}, ${u.bankAccountName})`;
      return ["not_converted", label, u.direction === "in" ? amount : "", u.direction === "out" ? amount : "", "", u.currencyCode, 1];
    }),
  ];

  return new NextResponse(toCsv([header, ...rows]), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="cash-flow-${period.from}_${period.to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
