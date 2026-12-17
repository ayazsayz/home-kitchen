import { NextResponse } from "next/server";
import { currentStaff } from "@/lib/require-staff";
import { startInvoiceCheckout } from "@/lib/billing";

/** The address the owner is using (behind proxies too), so the payment page sends them back to the same place. */
function origin(req: Request) {
  const h = req.headers;
  const host = h.get("x-forwarded-host") || h.get("host");
  if (!host) return new URL(req.url).origin;
  const proto = h.get("x-forwarded-proto")?.split(",")[0] || new URL(req.url).protocol.replace(":", "");
  return `${proto}://${host}`;
}

/** Owner pays an invoice by card: { invoice_id } → { url } of the provider's payment page. */
export async function POST(req: Request) {
  const me = await currentStaff();
  if (!me || me.role !== "owner") return NextResponse.json({ error: "Only the owner can do this" }, { status: 403 });
  const { invoice_id } = await req.json().catch(() => ({}));
  const r = await startInvoiceCheckout(me.restaurantId, String(invoice_id ?? ""), origin(req), { userId: me.userId, email: me.email });
  return "error" in r ? NextResponse.json({ error: r.error }, { status: 409 }) : NextResponse.json({ ok: true, url: r.url });
}
