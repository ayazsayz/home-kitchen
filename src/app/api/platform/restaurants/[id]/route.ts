import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { currentPlatformAdmin, STATUSES, type Status } from "@/lib/platform";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Change a restaurant's status (trial / active / overdue / suspended / cancelled) or name. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentPlatformAdmin())) return bad("Platform admins only", 403);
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
  if (!Object.keys(patch).length) return bad("Nothing to change");
  const { data, error } = await supabaseAdmin().from("restaurants").update(patch).eq("id", id).select("id").maybeSingle();
  if (error || !data) return bad("Restaurant not found", 404);
  return NextResponse.json({ ok: true });
}
