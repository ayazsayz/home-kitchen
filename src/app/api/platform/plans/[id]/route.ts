import { audit } from "@/lib/support";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { cleanPlan, platformCan } from "@/lib/platform";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Change a plan (all fields). Restaurants on it get the new limits and features straight away. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("plans");
  if (!admin) return bad("Your platform role can't do this", 403);
  const { id } = await params;
  const p = cleanPlan(await req.json().catch(() => ({})));
  if (typeof p === "string") return bad(p);
  const { data, error } = await supabaseAdmin().from("plans").update(p).eq("id", id).select("id").maybeSingle();
  if (error) return bad(error.code === "23505" ? `A plan with code "${p.code}" already exists` : "Could not save the plan", 409);
  if (!data) return bad("Plan not found", 404);
  await audit(admin, "plan_update", null, { plan: p.code, ...p });
  return NextResponse.json({ ok: true });
}

/** Delete a plan nobody is on (otherwise untick "Offered" to hide it). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("plans");
  if (!admin) return bad("Your platform role can't do this", 403);
  const { id } = await params;
  const { count } = await supabaseAdmin().from("restaurants").select("id", { count: "exact", head: true }).eq("plan_id", id);
  if (count) return bad(`${count} restaurant${count === 1 ? " is" : "s are"} on this plan — move them first, or untick "Offered"`, 409);
  const { data: gone } = await supabaseAdmin().from("plans").delete().eq("id", id).select("code").maybeSingle();
  if (gone) await audit(admin, "plan_delete", null, { plan: gone.code });
  return NextResponse.json({ ok: true });
}
