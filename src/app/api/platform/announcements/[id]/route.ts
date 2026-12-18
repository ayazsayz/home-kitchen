import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { platformCan } from "@/lib/platform";
import { cleanAnnouncement } from "@/lib/announcements";
import { audit } from "@/lib/support";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Change an announcement (all fields), or { end: true } to stop showing it now. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("announcements");
  if (!admin) return bad("Your platform role can't do this", 403);
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  const db = supabaseAdmin();
  if (b.end === true) {
    const { data } = await db.from("announcements").update({ ends_at: new Date().toISOString() }).eq("id", id).select("title").maybeSingle();
    if (!data) return bad("Announcement not found", 404);
    await audit(admin, "announcement_end", null, { title: data.title });
    return NextResponse.json({ ok: true });
  }
  const a = cleanAnnouncement(b);
  if (typeof a === "string") return bad(a);
  const { data } = await db.from("announcements").update(a).eq("id", id).select("id").maybeSingle();
  if (!data) return bad("Announcement not found", 404);
  await audit(admin, "announcement_update", null, { title: a.title });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("announcements");
  if (!admin) return bad("Your platform role can't do this", 403);
  const { id } = await params;
  const { data } = await supabaseAdmin().from("announcements").delete().eq("id", id).select("title").maybeSingle();
  if (data) await audit(admin, "announcement_delete", null, { title: data.title });
  return NextResponse.json({ ok: true });
}
