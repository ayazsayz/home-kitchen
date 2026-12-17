import { NextResponse } from "next/server";
import { currentPlatformAdmin, platformCan } from "@/lib/platform";
import { issueNext, listInvoices, manualInvoice } from "@/lib/billing";

export const dynamic = "force-dynamic";
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(req: Request) {
  if (!(await currentPlatformAdmin())) return bad("Platform admins only", 403);
  return NextResponse.json({ invoices: await listInvoices(new URL(req.url).searchParams.get("restaurant") || undefined) });
}

/** { restaurant_id, next: true } = the next period's invoice now; or a one-off { restaurant_id, description, amount, currency, due_at }. */
export async function POST(req: Request) {
  const admin = await platformCan("billing");
  if (!admin) return bad("Your platform role can't do this", 403);
  const b = await req.json().catch(() => ({}));
  const rid = String(b.restaurant_id ?? "");
  if (!rid) return bad("Choose a restaurant");
  if (b.next) {
    const inv = await issueNext(rid, admin);
    return inv ? NextResponse.json({ ok: true, number: inv.number }) : bad("No invoice to make (no plan, or this period has one already)", 409);
  }
  const description = String(b.description ?? "").trim().slice(0, 200);
  const amount = Number(b.amount);
  const due = new Date(String(b.due_at ?? ""));
  if (!description) return bad("Enter what it's for");
  if (!(amount > 0)) return bad("Enter the amount");
  if (isNaN(due.getTime())) return bad("Enter the due date");
  const err = await manualInvoice(rid, { description, amount, currency: String(b.currency || "PKR").toUpperCase().slice(0, 3), due_at: due.toISOString() }, admin);
  return err ? bad(err, 500) : NextResponse.json({ ok: true });
}
