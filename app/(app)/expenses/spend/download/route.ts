import { NextResponse, type NextRequest } from "next/server";
import { decideAccess } from "@/src/auth/access";
import { getViewer } from "@/src/auth/dal";
import { minorToDecimal, toCsv, type Cell } from "@/src/domain/csv";
import { loadSpend } from "@/src/domain/spend-queries";
import { parsePeriod } from "@/src/domain/spend";

// CSV of the spend summary for a period: one row per month, category, vendor, project, each bill or bank charge that
// could not be converted, and one not_explained row when there are unexplained charges. Amounts are in the
// base currency, except unconverted rows which keep their own currency.
export async function GET(request: NextRequest) {
  const viewer = await getViewer();
  const decision = decideAccess(viewer, ["accounts", "admin"]);
  if (decision === "forbidden") return new NextResponse("Forbidden", { status: 403 });
  if (decision !== "ok") return NextResponse.redirect(new URL("/", request.url));

  const period = parsePeriod(request.nextUrl.searchParams.get("from"), request.nextUrl.searchParams.get("to"), new Date());
  const { summary, base, currencies } = await loadSpend(period);
  const places = base.decimal_places;
  const share = (fraction: number) => (fraction * 100).toFixed(1);

  const header: Cell[] = ["section", "name", "amount", "currency", "share_percent", "items"];
  const rows: Cell[][] = [
    ...summary.months.map((m) => ["month", m.month, minorToDecimal(m.totalMinor, places), base.code, "", m.itemCount]),
    ...summary.categories.map((c) => ["category", c.name, minorToDecimal(c.totalMinor, places), base.code, share(c.share), c.itemCount]),
    ...summary.vendors.map((v) => ["vendor", v.name, minorToDecimal(v.totalMinor, places), base.code, share(v.share), v.itemCount]),
    ...summary.projects.map((p) => ["project", p.name, minorToDecimal(p.totalMinor, places), base.code, share(p.share), p.itemCount]),
    ...summary.unconverted.map((u) => {
      const currency = currencies.find((c) => c.code === u.currencyCode);
      const label = u.kind === "bill" ? `${u.vendorName} (${u.billDate})` : `${u.description} (${u.bookedOn})`;
      return ["not_converted", label, minorToDecimal(u.amountMinor, currency?.decimal_places ?? 2), u.currencyCode, "", 1];
    }),
    ...(summary.unexplained.count > 0
      ? [["not_explained", "Not explained yet", minorToDecimal(summary.unexplained.totalMinor, places), base.code, "", summary.unexplained.count]]
      : []),
  ];

  return new NextResponse(toCsv([header, ...rows]), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="spend-${period.from}_${period.to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
