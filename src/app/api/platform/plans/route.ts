import { audit } from "@/lib/support";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { cleanPlan, currentPlatformAdmin, platformCan, listPlans } from "@/lib/platform";

export const dynamic = "force-dynamic";
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  if (!(await currentPlatformAdmin())) return bad("Platform admins only", 403);
  return NextResponse.json({ plans: await listPlans() });
}

/** New plan. */
export async function POST(req: Request) {
  const admin = await platformCan("plans");
  if (!admin) return bad("Your platform role can't do this", 403);
  const p = cleanPlan(await req.json().catch(() => ({})));
  if (typeof p === "string") return bad(p);
  const { data, error } = await supabaseAdmin().from("plans").insert(p).select("id").single();
  if (error) return bad(error.code === "23505" ? `A plan with code "${p.code}" already exists` : "Could not save the plan", 409);
  await audit(admin, "plan_create", null, { plan: p.code, ...p });
  return NextResponse.json({ ok: true, id: data.id });
}
