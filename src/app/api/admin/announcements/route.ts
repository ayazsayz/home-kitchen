import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { currentStaff } from "@/lib/require-staff";

/** Staff dismiss an announcement: { id }. */
export async function POST(req: Request) {
  const me = await currentStaff();
  if (!me) return NextResponse.json({ error: "Staff only" }, { status: 403 });
  const { id } = await req.json().catch(() => ({}));
  if (!/^[0-9a-f-]{36}$/i.test(String(id ?? ""))) return NextResponse.json({ error: "Unknown announcement" }, { status: 400 });
  const db = supabaseAdmin();
  const { data: a } = await db.from("announcements").select("dismissible").eq("id", id).maybeSingle();
  if (!a?.dismissible) return NextResponse.json({ error: "This announcement can't be dismissed" }, { status: 400 });
  await db.from("announcement_reads").upsert({ announcement_id: id, user_id: me.userId, restaurant_id: me.restaurantId }, { onConflict: "announcement_id,user_id" });
  return NextResponse.json({ ok: true });
}
