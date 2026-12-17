import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { listAudit } from "@/lib/support";

export const dynamic = "force-dynamic";

/** Latest audit log entries, optionally for one restaurant (?restaurant=<id>). */
export async function GET(req: Request) {
  if (!(await currentPlatformAdmin())) return NextResponse.json({ error: "Platform admins only" }, { status: 403 });
  const rid = new URL(req.url).searchParams.get("restaurant") || undefined;
  return NextResponse.json({ entries: await listAudit(rid) });
}
