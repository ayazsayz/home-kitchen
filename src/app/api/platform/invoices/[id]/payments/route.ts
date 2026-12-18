import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { METHODS, recordPayment, type Method } from "@/lib/billing";

/** Record a payment received for this invoice: { amount, method, reference, note?, paid_at? }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("billing");
  if (!admin) return NextResponse.json({ error: "Your platform role can't do this" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const amount = Number(b.amount);
  if (!(amount > 0)) return NextResponse.json({ error: "Enter the amount" }, { status: 400 });
  if (!METHODS.includes(b.method)) return NextResponse.json({ error: "Choose how it was paid" }, { status: 400 });
  const paidAt = b.paid_at ? new Date(String(b.paid_at)) : null;
  const err = await recordPayment((await params).id, {
    amount, method: b.method as Method, reference: String(b.reference ?? "").trim().slice(0, 100), note: String(b.note ?? "").slice(0, 300),
    paid_at: paidAt && !isNaN(paidAt.getTime()) ? paidAt.toISOString() : undefined,
  }, admin);
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true });
}
