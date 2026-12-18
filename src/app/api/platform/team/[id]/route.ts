import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { updateMember } from "@/lib/platform-team";

/** { role?, active?, name?, password?, reset_mfa? } */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("team");
  if (!admin) return NextResponse.json({ error: "Your platform role can't do this" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const err = await updateMember(admin, (await params).id, {
    role: b.role === undefined ? undefined : String(b.role),
    active: b.active === undefined ? undefined : !!b.active,
    name: b.name === undefined ? undefined : String(b.name),
    password: b.password ? String(b.password) : undefined,
    resetMfa: b.reset_mfa === true,
  });
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true });
}
