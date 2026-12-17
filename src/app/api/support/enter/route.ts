import { NextResponse } from "next/server";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase-server";
import { requestBase } from "@/lib/platform-host";

export const dynamic = "force-dynamic";

/**
 * Restaurant address: signs a platform admin in with the one-time link made by a support login, then opens /admin.
 * Only works while that admin has a running support login for a restaurant.
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const t = u.searchParams.get("t") || "";
  const b = requestBase(req.headers, req.url); // this address (req.url can name the server, not the browser's address)
  const home = (p: string) => NextResponse.redirect(`${b.proto}://${b.host}${p}`);
  if (!t) return home("/admin/login");
  const sb = await supabaseServer();
  const { data, error } = await sb.auth.verifyOtp({ token_hash: t, type: "magiclink" });
  const user = data?.user;
  if (error || !user) return home("/admin/login");
  const { data: row } = await supabaseAdmin().from("staff").select("support_until").eq("user_id", user.id).not("support_until", "is", null).maybeSingle();
  if (!row || Date.parse(row.support_until) <= Date.now()) {
    await sb.auth.signOut();
    return home("/admin/login");
  }
  return home("/admin");
}
