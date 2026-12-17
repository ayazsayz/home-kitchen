import { NextResponse } from "next/server";
import { syncInvoiceCheckoutByRef } from "@/lib/billing";

/**
 * Webhook for invoice card payments (the platform's Stripe or Ziina account).
 * The payload is NOT trusted: only the payment id is read, then the provider is asked for the real status.
 * Point the provider's webhook at: https://YOUR-PLATFORM/api/billing/webhook
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const ref: unknown = body?.data?.object?.id ?? body?.data?.id ?? body?.id;
  if (typeof ref === "string" && ref.length < 200) {
    try {
      await syncInvoiceCheckoutByRef(ref);
    } catch (e) {
      console.error("billing webhook", e);
    }
  }
  return NextResponse.json({ received: true });
}
