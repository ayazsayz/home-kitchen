import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { supabaseAdmin } from "@/lib/supabase-server";
import { supportEntryUrl } from "@/lib/support";

/** "Go back to it": the way back into the restaurant you're logged in to for support. */
export async function POST(req: Request) {
  const admin = await platformCan("support");
  if (!admin) return NextResponse.json({ error: "Your platform role can't do this" }, { status: 403 });
  const { data: row } = await supabaseAdmin().from("staff").select("restaurant_id, support_until").eq("user_id", admin.userId).not("support_until", "is", null).maybeSingle();
  if (!row || Date.parse(row.support_until) <= Date.now()) return NextResponse.json({ error: "No support login running" }, { status: 409 });
  return NextResponse.json({ ok: true, url: await supportEntryUrl(admin, row.restaurant_id, req.headers, req.url) });
}
