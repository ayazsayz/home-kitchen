import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { confirmEnroll, issueSession } from "@/lib/platform-mfa";
import { audit } from "@/lib/support";

/** { code } from the new app → two-step sign-in on, and signed in to the portal. */
export async function POST(req: Request) {
  const admin = await currentPlatformAdmin();
  if (!admin) return NextResponse.json({ error: "Not a platform user" }, { status: 403 });
  const { code } = await req.json().catch(() => ({}));
  if (!(await confirmEnroll(admin.userId, String(code ?? "")))) return NextResponse.json({ error: "That code isn't right. Check the app and try the current code." }, { status: 401 });
  await issueSession(admin.userId, true);
  await audit(admin, "mfa_on", null, {});
  return NextResponse.json({ ok: true });
}
