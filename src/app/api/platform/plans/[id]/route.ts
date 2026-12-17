import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { cleanPlan, currentPlatformAdmin } from "@/lib/platform";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Change a plan (all fields). Restaurants on it get the new limits and features straight away. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentPlatformAdmin())) return bad("Platform admins only", 403);
  const { id } = await params;
  const p = cleanPlan(await req.json().catch(() => ({})));
  if (typeof p === "string") return bad(p);
  const { data, error } = await supabaseAdmin().from("plans").update(p).eq("id", id).select("id").maybeSingle();
  if (error) return bad(error.code === "23505" ? `A plan with code "${p.code}" already exists` : "Could not save the plan", 409);
  if (!data) return bad("Plan not found", 404);
  return NextResponse.json({ ok: true });
}

/** Delete a plan nobody is on (otherwise untick "Offered" to hide it). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentPlatformAdmin())) return bad("Platform admins only", 403);
  const { id } = await params;
  const { count } = await supabaseAdmin().from("restaurants").select("id", { count: "exact", head: true }).eq("plan_id", id);
  if (count) return bad(`${count} restaurant${count === 1 ? " is" : "s are"} on this plan — move them first, or untick "Offered"`, 409);
  await supabaseAdmin().from("plans").delete().eq("id", id);
  return NextResponse.json({ ok: true });
}
