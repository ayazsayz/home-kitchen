import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { currentPlatformAdmin, platformCan } from "@/lib/platform";
import { cleanAnnouncement, listAnnouncements } from "@/lib/announcements";
import { audit } from "@/lib/support";

export const dynamic = "force-dynamic";
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  if (!(await currentPlatformAdmin())) return bad("Platform admins only", 403);
  return NextResponse.json({ announcements: await listAnnouncements() });
}

/** New announcement for restaurants' staff screens. */
export async function POST(req: Request) {
  const admin = await platformCan("announcements");
  if (!admin) return bad("Your platform role can't do this", 403);
  const a = cleanAnnouncement(await req.json().catch(() => ({})));
  if (typeof a === "string") return bad(a);
  const { data, error } = await supabaseAdmin().from("announcements").insert({ ...a, created_by: admin.email }).select("id").single();
  if (error) return bad("Could not save the announcement", 500);
  await audit(admin, "announcement_create", a.restaurant_ids.length === 1 ? a.restaurant_ids[0] : null, { title: a.title, plans: a.plan_ids.length, restaurants: a.restaurant_ids.length, roles: a.roles });
  return NextResponse.json({ ok: true, id: data.id });
}
