import { isAiAccess } from "@/lib/plans";
import { audit } from "@/lib/support";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { platformCan, STATUSES, type Status } from "@/lib/platform";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Change a restaurant's status (trial / active / overdue / suspended / cancelled), name, plan, trial end or billing cycle. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("restaurants");
  if (!admin) return bad("Your platform role can't do this", 403);
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  const patch: Record<string, unknown> = {};
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status as Status)) return bad("Unknown status");
    patch.status = b.status;
  }
  if (b.name !== undefined) {
    const name = String(b.name).trim().slice(0, 80);
    if (!name) return bad("Enter a name");
    patch.name = name;
  }
  if (b.plan_id !== undefined) {
    const { data: plan } = await supabaseAdmin().from("plans").select("id").eq("id", String(b.plan_id)).maybeSingle();
    if (!plan) return bad("Unknown plan");
    patch.plan_id = plan.id;
  }
  if (b.trial_ends_at !== undefined) {
    const d = b.trial_ends_at ? new Date(String(b.trial_ends_at)) : null;
    if (d && isNaN(d.getTime())) return bad("Trial end: not a date");
    patch.trial_ends_at = d ? d.toISOString() : null;
  }
  if (b.paid_until !== undefined) {
    const d = b.paid_until ? new Date(String(b.paid_until)) : null;
    if (d && isNaN(d.getTime())) return bad("Paid until: not a date");
    patch.paid_until = d ? d.toISOString() : null;
  }
  if (b.ai_access !== undefined) {
    if (!isAiAccess(b.ai_access)) return bad("AI: plan, on or off");
    patch.ai_access = b.ai_access;
  }
  if (b.ai_limit !== undefined) {
    const n = b.ai_limit === null || b.ai_limit === "" ? null : Math.round(Number(b.ai_limit));
    if (n !== null && !(n >= 0)) return bad("AI limit: 0 or more (empty = the plan's)");
    patch.ai_limit = n;
  }
  if (b.billing_cycle !== undefined) {
    if (!["monthly", "yearly"].includes(b.billing_cycle)) return bad("Billing: monthly or yearly");
    patch.billing_cycle = b.billing_cycle;
  }
  if (!Object.keys(patch).length) return bad("Nothing to change");
  const { data: before } = await supabaseAdmin().from("restaurants").select("name, status, plan_id, trial_ends_at, billing_cycle, paid_until, ai_access, ai_limit").eq("id", id).maybeSingle();
  if (!before) return bad("Restaurant not found", 404);
  const { data, error } = await supabaseAdmin().from("restaurants").update(patch).eq("id", id).select("id").maybeSingle();
  if (error || !data) return bad("Restaurant not found", 404);
  const changes = Object.fromEntries(Object.keys(patch).map((k) => [k, { from: (before as Record<string, unknown>)[k] ?? null, to: patch[k] }]));
  await audit(admin, "restaurant_update", id, changes);
  return NextResponse.json({ ok: true });
}
