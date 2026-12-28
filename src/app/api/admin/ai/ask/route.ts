import { NextResponse } from "next/server";
import { currentStaff } from "@/lib/require-staff";
import { supabaseAdmin } from "@/lib/supabase-server";
import { AiError, aiBlocked } from "@/lib/ai";
import { askBusiness, type AskTurn } from "@/lib/ai-ask";

export const maxDuration = 120;

/** Ask your business: { question, history? } → { answer }. Owners, and managers who see every branch. */
export async function POST(req: Request) {
  const me = await currentStaff();
  if (!me || !(me.role === "owner" || me.role === "manager")) return NextResponse.json({ error: "Owners and managers only" }, { status: 403 });
  if (me.branchIds?.length) return NextResponse.json({ error: "Ask AI needs access to all branches" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const q = String(b.question ?? "").trim();
  if (q.length < 3) return NextResponse.json({ error: "Type a question" }, { status: 400 });
  if (q.length > 1000) return NextResponse.json({ error: "Keep the question shorter" }, { status: 400 });
  const history: AskTurn[] = Array.isArray(b.history) ? b.history.filter((t: AskTurn) => t && typeof t.q === "string" && typeof t.a === "string") : [];
  const blocked = await aiBlocked(me.restaurantId);
  if (blocked) return NextResponse.json({ error: blocked }, { status: 403 });
  const { data: r } = await supabaseAdmin().from("restaurants").select("name").eq("id", me.restaurantId).maybeSingle();
  try {
    return NextResponse.json({ ok: true, ...(await askBusiness(q, history, { rid: me.restaurantId, userId: me.userId, restaurant: r?.name ?? "the restaurant" })) });
  } catch (e) {
    if (!(e instanceof AiError)) console.error("ask", e);
    return NextResponse.json({ error: e instanceof AiError ? e.message : "Couldn't answer that — try again" }, { status: e instanceof AiError ? e.status : 500 });
  }
}
