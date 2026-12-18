import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { checkCode, endSession, issueSession, mfaEnabled } from "@/lib/platform-mfa";
import { mfaRequired } from "@/lib/platform-session";
import { audit } from "@/lib/support";

/** After the password: { code? } → the portal session. Needs the authenticator code when two-step sign-in is on. */
export async function POST(req: Request) {
  const admin = await currentPlatformAdmin();
  if (!admin) return NextResponse.json({ error: "Not a platform user" }, { status: 403 });
  const { code } = await req.json().catch(() => ({}));
  const on = await mfaEnabled(admin.userId);
  if (on) {
    if (!code || !(await checkCode(admin.userId, String(code)))) {
      await audit(admin, "sign_in_failed", null, { why: "wrong code" });
      return NextResponse.json({ error: "That code isn't right (or was already used). Try the next one." }, { status: 401 });
    }
  } else if (mfaRequired()) {
    return NextResponse.json({ error: "Set up two-step sign-in first", mfa: "enroll" }, { status: 409 });
  }
  await issueSession(admin.userId, on);
  await audit(admin, "sign_in", null, { two_step: on });
  return NextResponse.json({ ok: true });
}

/** Sign out of the portal. */
export async function DELETE() {
  await endSession();
  return NextResponse.json({ ok: true });
}
