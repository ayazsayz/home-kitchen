import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";
import { voidInvoice } from "@/lib/billing";

/** { action: "void" } */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await currentPlatformAdmin();
  if (!admin) return NextResponse.json({ error: "Platform admins only" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b.action !== "void") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  const err = await voidInvoice((await params).id, admin);
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true });
}
