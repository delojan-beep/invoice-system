import { NextResponse, type NextRequest } from "next/server";
import { decideAccess } from "@/src/auth/access";
import { getViewer } from "@/src/auth/dal";
import { createClient } from "@/src/supabase/server";

// Opens an inbox item's file through a short-lived signed link. Same rule as the bill files:
// only accounts and admin (with two-factor) get one.
export async function GET(request: NextRequest, { params }: RouteContext<"/expenses/inbox/[id]/file">) {
  const viewer = await getViewer();
  const decision = decideAccess(viewer, ["accounts", "admin"]);
  if (decision === "forbidden") return new NextResponse("Forbidden", { status: 403 });
  // Signed out or mid-way through two-factor: "/" sends them to the right step.
  if (decision !== "ok") return NextResponse.redirect(new URL("/", request.url));

  const { id } = await params;
  const supabase = await createClient();
  const { data: item } = await supabase.from("bill_inbox").select("storage_path").eq("id", id).maybeSingle();
  if (!item?.storage_path) return new NextResponse("Not found", { status: 404 });

  const { data, error } = await supabase.storage.from("bill-files").createSignedUrl(item.storage_path, 60);
  if (error || !data) return new NextResponse("Not found", { status: 404 });

  return NextResponse.redirect(data.signedUrl);
}
