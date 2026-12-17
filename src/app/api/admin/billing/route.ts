import { NextResponse } from "next/server";
import { currentStaff } from "@/lib/require-staff";
import { METHODS, reportPayment, type Method } from "@/lib/billing";

/** The owner tells the platform they've paid an invoice: { invoice_id, amount, method, reference, note? }. Owner only. */
export async function POST(req: Request) {
  const me = await currentStaff();
  if (!me || me.role !== "owner") return NextResponse.json({ error: "Only the owner can do this" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const amount = Number(b.amount);
  const reference = String(b.reference ?? "").trim().slice(0, 100);
  if (!(amount > 0)) return NextResponse.json({ error: "Enter the amount you paid" }, { status: 400 });
  if (!METHODS.includes(b.method)) return NextResponse.json({ error: "Choose how you paid" }, { status: 400 });
  if (!reference && b.method !== "cash") return NextResponse.json({ error: "Enter the transaction / reference number" }, { status: 400 });
  const err = await reportPayment(me.restaurantId, String(b.invoice_id ?? ""), { amount, method: b.method as Method, reference, note: String(b.note ?? "").slice(0, 300) }, { userId: me.userId, email: me.email });
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true });
}
