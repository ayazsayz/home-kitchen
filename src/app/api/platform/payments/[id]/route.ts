import { NextResponse } from "next/server";
import { platformCan } from "@/lib/platform";
import { reviewPayment } from "@/lib/billing";

/** Confirm or reject a payment a restaurant reported: { action: "confirm" | "reject" }. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await platformCan("billing");
  if (!admin) return NextResponse.json({ error: "Your platform role can't do this" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b.action !== "confirm" && b.action !== "reject") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  const err = await reviewPayment((await params).id, b.action === "confirm", admin);
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true });
}
