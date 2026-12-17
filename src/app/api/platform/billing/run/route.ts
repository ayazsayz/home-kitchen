import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { runBilling } from "@/lib/billing";

/** "Run billing now" in the portal (the same job runs daily from cron). */
export async function POST() {
  if (!(await currentPlatformAdmin())) return NextResponse.json({ error: "Platform admins only" }, { status: 403 });
  return NextResponse.json({ ok: true, ...(await runBilling()) });
}
