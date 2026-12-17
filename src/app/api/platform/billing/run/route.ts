import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { runBilling } from "@/lib/billing";

/** "Run billing now" in the portal (the same job runs daily from cron). */
export async function POST() {
  if (!(await platformCan("billing"))) return NextResponse.json({ error: "Your platform role can't do this" }, { status: 403 });
  return NextResponse.json({ ok: true, ...(await runBilling()) });
}
