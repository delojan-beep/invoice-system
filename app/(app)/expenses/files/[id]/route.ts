import { NextResponse, type NextRequest } from "next/server";
import { decideAccess } from "@/src/auth/access";
import { getViewer } from "@/src/auth/dal";
import { createClient } from "@/src/supabase/server";

// Opens a bill file through a short-lived signed link. Only accounts and admin (with two-factor) get one.
export async function GET(request: NextRequest, { params }: RouteContext<"/expenses/files/[id]">) {
  const viewer = await getViewer();
  const decision = decideAccess(viewer, ["accounts", "admin"]);
  if (decision === "forbidden") return new NextResponse("Forbidden", { status: 403 });
  // Signed out or mid-way through two-factor: "/" sends them to the right step.
  if (decision !== "ok") return NextResponse.redirect(new URL("/", request.url));

  const { id } = await params;
  const supabase = await createClient();
  const { data: file } = await supabase.from("bill_files").select("storage_path").eq("id", id).maybeSingle();
  if (!file) return new NextResponse("Not found", { status: 404 });

  const { data, error } = await supabase.storage.from("bill-files").createSignedUrl(file.storage_path, 60);
  if (error || !data) return new NextResponse("Not found", { status: 404 });

  return NextResponse.redirect(data.signedUrl);
}
