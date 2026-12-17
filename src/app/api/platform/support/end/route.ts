import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { endSupport } from "@/lib/support";

/** End your support login and go back to the portal. */
export async function POST() {
  const admin = await currentPlatformAdmin();
  if (!admin) return NextResponse.json({ error: "Platform admins only" }, { status: 403 });
  await endSupport(admin);
  return NextResponse.json({ ok: true, url: "/platform" });
}
