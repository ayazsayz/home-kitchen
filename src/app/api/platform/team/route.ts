import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { invite, listTeam } from "@/lib/platform-team";

export const dynamic = "force-dynamic";
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  if (!(await platformCan("team"))) return bad("Your platform role can't do this", 403);
  return NextResponse.json({ team: await listTeam() });
}

/** Add someone: { email, name, role, password? } (password needed when they don't have a login yet). */
export async function POST(req: Request) {
  const admin = await platformCan("team");
  if (!admin) return bad("Your platform role can't do this", 403);
  const b = await req.json().catch(() => ({}));
  const err = await invite(admin, { email: String(b.email ?? ""), name: String(b.name ?? ""), role: String(b.role ?? ""), password: b.password ? String(b.password) : undefined });
  return err ? bad(err, 409) : NextResponse.json({ ok: true });
}
