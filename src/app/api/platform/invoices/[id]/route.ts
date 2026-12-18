import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { voidInvoice } from "@/lib/billing";

/** { action: "void" } */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("billing");
  if (!admin) return NextResponse.json({ error: "Your platform role can't do this" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b.action !== "void") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  const err = await voidInvoice((await params).id, admin);
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true });
}
