import { NextResponse } from "next/server";
import { currentStaff } from "@/lib/require-staff";
import { supabaseServer } from "@/lib/supabase-server";
import { endSupport } from "@/lib/support";
import { platformUrl } from "@/lib/platform-host";

/** End support login from the restaurant's screens: removes it, signs out here, and returns the portal's address. */
export async function POST(req: Request) {
  const me = await currentStaff();
  const url = platformUrl(req.headers, req.url, "/platform");
  if (!me?.support) return NextResponse.json({ ok: true, url });
  await endSupport({ userId: me.userId, email: me.email });
  await (await supabaseServer()).auth.signOut();
  return NextResponse.json({ ok: true, url });
}
