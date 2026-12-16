import { NextResponse, type NextRequest } from "next/server";
import { decideAccess } from "@/src/auth/access";
import { getViewer } from "@/src/auth/dal";
import { minorToDecimal, toCsv, type Cell } from "@/src/domain/csv";
import { loadSpend } from "@/src/domain/spend-queries";
import { parsePeriod } from "@/src/domain/spend";

// CSV of the spend summary for a period: one row per month, category, vendor, and each bill that
// could not be converted. Amounts are in the base currency, except unconverted rows which keep their own currency.
export async function GET(request: NextRequest) {
  const viewer = await getViewer();
  const decision = decideAccess(viewer, ["accounts", "admin"]);
  if (decision === "forbidden") return new NextResponse("Forbidden", { status: 403 });
  if (decision !== "ok") return NextResponse.redirect(new URL("/", request.url));

  const period = parsePeriod(request.nextUrl.searchParams.get("from"), request.nextUrl.searchParams.get("to"), new Date());
  const { summary, base, currencies } = await loadSpend(period);
  const places = base.decimal_places;
  const share = (fraction: number) => (fraction * 100).toFixed(1);

  const header: Cell[] = ["section", "name", "amount", "currency", "share_percent", "bills"];
  const rows: Cell[][] = [
    ...summary.months.map((m) => ["month", m.month, minorToDecimal(m.totalMinor, places), base.code, "", m.billCount]),
    ...summary.categories.map((c) => ["category", c.name, minorToDecimal(c.totalMinor, places), base.code, share(c.share), c.billCount]),
    ...summary.vendors.map((v) => ["vendor", v.name, minorToDecimal(v.totalMinor, places), base.code, share(v.share), v.billCount]),
    ...summary.unconverted.map((u) => {
      const currency = currencies.find((c) => c.code === u.currencyCode);
      return [
        "not_converted",
        `${u.vendorName} (${u.billDate})`,
        minorToDecimal(u.amountMinor, currency?.decimal_places ?? 2),
        u.currencyCode,
        "",
        1,
      ];
    }),
  ];

  return new NextResponse(toCsv([header, ...rows]), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="spend-${period.from}_${period.to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
