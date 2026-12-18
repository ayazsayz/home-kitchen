import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { mfaEnabled } from "@/lib/platform-mfa";
import { mfaRequired } from "@/lib/platform-session";

export const dynamic = "force-dynamic";

/** Sign-in page: is this login a platform user, and what's the next step? mfa: verify (code) · enroll (must set up) · none. */
export async function GET() {
  const admin = await currentPlatformAdmin();
  if (!admin) return NextResponse.json({ platform: false });
  const on = await mfaEnabled(admin.userId);
  return NextResponse.json({ platform: true, email: admin.email, mfa: on ? "verify" : mfaRequired() ? "enroll" : "none", mfaOn: on });
}
