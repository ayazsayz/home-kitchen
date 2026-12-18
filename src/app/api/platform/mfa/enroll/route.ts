import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { currentSession, mfaEnabled, startEnroll } from "@/lib/platform-mfa";

/** Start setting up an authenticator app → { qr, secret }. Changing an app that's already on needs a portal session. */
export async function POST() {
  const admin = await currentPlatformAdmin();
  if (!admin) return NextResponse.json({ error: "Not a platform user" }, { status: 403 });
  if ((await mfaEnabled(admin.userId)) && !(await currentSession(admin.userId))) {
    return NextResponse.json({ error: "Sign in with your current code first" }, { status: 403 });
  }
  const r = await startEnroll(admin.userId, admin.email);
  return NextResponse.json({ ok: true, qr: r.qr, secret: r.secret });
}
