import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { startSupport, supportEntryUrl } from "@/lib/support";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Log in to a restaurant as its owner for support: { restaurant_id, reason }. Logged in the audit log. */
export async function POST(req: Request) {
  const admin = await platformCan("support");
  if (!admin) return bad("Your platform role can't do this", 403);
  const b = await req.json().catch(() => ({}));
  const reason = String(b.reason ?? "").trim().slice(0, 200);
  if (reason.length < 3) return bad("Say why you're logging in (it goes in the audit log)");
  const r = await startSupport(admin, String(b.restaurant_id ?? ""), reason);
  if ("error" in r) return bad(r.error, 409);
  return NextResponse.json({ ok: true, until: r.until, url: await supportEntryUrl(admin, String(b.restaurant_id), req.headers, req.url) });
}
