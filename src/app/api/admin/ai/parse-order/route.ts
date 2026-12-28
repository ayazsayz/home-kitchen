import { NextResponse } from "next/server";
import { currentStaff } from "@/lib/require-staff";
import { canOpen } from "@/lib/roles";
import { getMenu, getSettings } from "@/lib/data";
import { currencyOf } from "@/lib/format";
import { AiError, aiBlocked } from "@/lib/ai";
import { parseOrderText } from "@/lib/ai-order";

export const maxDuration = 60;

/** POS: { text } (a customer's message) → order lines and customer details to check and add. */
export async function POST(req: Request) {
  const me = await currentStaff();
  if (!me || !canOpen(me.role, "/admin/new-order")) return NextResponse.json({ error: "Staff only" }, { status: 403 });
  const { text } = await req.json().catch(() => ({}));
  const t = String(text ?? "").trim();
  if (t.length < 3) return NextResponse.json({ error: "Paste the customer's message first" }, { status: 400 });
  if (t.length > 4000) return NextResponse.json({ error: "That's too long — paste just the order part" }, { status: 400 });
  const blocked = await aiBlocked(me.restaurantId);
  if (blocked) return NextResponse.json({ error: blocked }, { status: 403 });
  try {
    const [settings, menu] = await Promise.all([getSettings(), getMenu()]);
    const parsed = await parseOrderText(t, menu.items.filter((i) => i.available), menu.items, { rid: me.restaurantId, userId: me.userId, currency: currencyOf(settings).code });
    return NextResponse.json({ ok: true, ...parsed });
  } catch (e) {
    const status = e instanceof AiError ? e.status : 500;
    if (!(e instanceof AiError)) console.error("parse-order", e);
    return NextResponse.json({ error: e instanceof AiError ? e.message : "Couldn't read that message — try again" }, { status });
  }
}
