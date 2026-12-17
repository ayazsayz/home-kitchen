import "server-only";
import { supabaseAdmin } from "./supabase-server";
import { audit } from "./support";
import { getBillingProvider } from "./payments/providers";

/**
 * Billing (migration 026). Each restaurant is paid up to `paid_until`. The daily job (runBilling):
 *  1. issues the next period's invoice LEAD_DAYS before paid_until (due on paid_until);
 *  2. marks restaurants with an unpaid invoice past its due date "overdue";
 *  3. pauses ("suspended") them GRACE_DAYS after the due date.
 * A confirmed payment that covers an invoice marks it paid, moves paid_until to the period end and reactivates.
 */

export const LEAD_DAYS = Number(process.env.BILLING_LEAD_DAYS || 7);
export const GRACE_DAYS = Number(process.env.BILLING_GRACE_DAYS || 7);
export const METHODS = ["bank", "cash", "jazzcash", "easypaisa", "card", "other"] as const;
export type Method = (typeof METHODS)[number];
export const METHOD_LABEL: Record<Method, string> = { bank: "Bank transfer", cash: "Cash", jazzcash: "JazzCash", easypaisa: "Easypaisa", card: "Card", other: "Other" };

export type Invoice = {
  id: string; number: string; restaurant_id: string; plan_id: string | null; description: string;
  period_start: string | null; period_end: string | null; amount: number; currency: string;
  status: "open" | "paid" | "void"; issued_at: string; due_at: string; paid_at: string | null; created_by: string;
};
export type Payment = {
  id: string; invoice_id: string; restaurant_id: string; amount: number; method: Method; reference: string; note: string;
  status: "pending" | "confirmed" | "rejected"; reported_by: string; confirmed_by: string; paid_at: string; created_at: string;
};
type Who = { userId: string | null; email: string };
const SYSTEM: Who = { userId: null, email: "billing" };

const DAY = 86400000;
const num = <T extends { amount: unknown }>(x: T) => ({ ...x, amount: Number(x.amount) });
export const isOverdue = (i: Pick<Invoice, "status" | "due_at">, now = Date.now()) => i.status === "open" && Date.parse(i.due_at) < now;
export const pauseDate = (i: Pick<Invoice, "due_at">) => new Date(Date.parse(i.due_at) + GRACE_DAYS * DAY).toISOString();

function addCycle(iso: string, cycle: string) {
  const d = new Date(iso);
  if (cycle === "yearly") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
}

async function newNumber() {
  const { data, error } = await supabaseAdmin().rpc("next_invoice_number");
  if (error || !data) throw new Error("Could not number the invoice");
  return String(data);
}

/** Emails the restaurant's owner(s) through Resend, if set up. Never fails the caller. */
async function emailOwners(rid: string, subject: string, lines: string[]) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return;
  const { data: owners } = await supabaseAdmin().from("staff").select("email").eq("restaurant_id", rid).eq("role", "owner").eq("active", true).is("support_until", null);
  const to = (owners ?? []).map((o) => o.email).filter(Boolean);
  if (!to.length) return;
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.BILLING_FROM || process.env.SUMMARY_FROM || "Billing <onboarding@resend.dev>",
      to, subject, text: lines.join("\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join(""),
    }),
  }).catch((e) => console.error("billing email", e));
}

const money = (n: number, c: string) => `${c} ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const date = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Next period's invoice for a restaurant (from paid_until), unless it exists already. Free plans are marked paid. */
export async function issueNext(rid: string, by: Who = SYSTEM, now = new Date()): Promise<Invoice | null> {
  const db = supabaseAdmin();
  const { data: r } = await db.from("restaurants").select("id, name, status, paid_until, billing_cycle, plans(id, name, price_monthly, price_yearly, currency)").eq("id", rid).maybeSingle();
  const plan = r?.plans as unknown as { id: string; name: string; price_monthly: number; price_yearly: number; currency: string } | null;
  if (!r || !plan || !["trial", "active", "overdue", "suspended"].includes(r.status)) return null;
  const start = r.paid_until ?? now.toISOString();
  const { data: dup } = await db.from("invoices").select("id").eq("restaurant_id", rid).eq("period_start", start).neq("status", "void").maybeSingle();
  if (dup) return null;
  const yearly = r.billing_cycle === "yearly";
  const end = addCycle(start, r.billing_cycle);
  const amount = Number(yearly ? plan.price_yearly : plan.price_monthly);
  const due = new Date(Math.max(Date.parse(start), now.getTime())).toISOString();
  const { data: inv, error } = await db.from("invoices").insert({
    number: await newNumber(), restaurant_id: rid, plan_id: plan.id, currency: plan.currency, amount,
    description: `${plan.name} plan — ${yearly ? "1 year" : "1 month"} (${date(start)} – ${date(end)})`,
    period_start: start, period_end: end, due_at: due, created_by: by.email,
    ...(amount === 0 ? { status: "paid", paid_at: now.toISOString() } : {}),
  }).select("*").single();
  if (error) {
    if (error.code === "23505") return null; // made by a parallel run
    throw error;
  }
  await audit(by, "invoice_issue", rid, { number: inv.number, amount, currency: plan.currency, due: due });
  if (amount === 0) await db.from("restaurants").update({ paid_until: end }).eq("id", rid);
  else await emailOwners(rid, `Invoice ${inv.number} — ${money(amount, plan.currency)} due ${date(due)}`, [
    `Hello ${r.name},`, `Your invoice ${inv.number} for ${inv.description} is ${money(amount, plan.currency)}, due ${date(due)}.`,
    "You can see it and tell us when you've paid on the Plan page of your staff screens.", payInstructions(),
  ]);
  return num(inv) as Invoice;
}

/** The daily billing job. Safe to run more than once a day. */
export async function runBilling(now = new Date()) {
  const db = supabaseAdmin();
  const out = { issued: [] as string[], overdue: [] as string[], suspended: [] as string[], cardPaid: 0 };
  // card payments whose webhook may have been missed — before deciding who is overdue
  out.cardPaid = await syncOpenCheckouts();
  const soon = new Date(now.getTime() + LEAD_DAYS * DAY).toISOString();

  // 1. invoices for periods starting within LEAD_DAYS
  const { data: due } = await db.from("restaurants").select("id").in("status", ["trial", "active", "overdue"]).not("plan_id", "is", null).lte("paid_until", soon);
  for (const r of due ?? []) {
    const inv = await issueNext(r.id, SYSTEM, now);
    if (inv) out.issued.push(inv.number);
  }

  // 2 + 3. unpaid invoices past their due date
  const { data: late } = await db.from("invoices").select("restaurant_id, number, due_at, amount, currency, restaurants(name, status)").eq("status", "open").lt("due_at", now.toISOString()).order("due_at");
  const seen = new Set<string>();
  for (const i of late ?? []) {
    if (seen.has(i.restaurant_id)) continue; // the oldest unpaid invoice decides
    seen.add(i.restaurant_id);
    const r = i.restaurants as unknown as { name: string; status: string };
    const pauseAt = Date.parse(i.due_at) + GRACE_DAYS * DAY;
    if (now.getTime() >= pauseAt && ["trial", "active", "overdue"].includes(r.status)) {
      await db.from("restaurants").update({ status: "suspended" }).eq("id", i.restaurant_id);
      await audit(SYSTEM, "restaurant_update", i.restaurant_id, { status: { from: r.status, to: "suspended" }, why: `invoice ${i.number} unpaid` });
      await emailOwners(i.restaurant_id, `${r.name} is paused — invoice ${i.number} is unpaid`, [
        `Invoice ${i.number} (${money(Number(i.amount), i.currency)}) was due ${date(i.due_at)} and is still unpaid, so online ordering is paused.`,
        "Pay and tell us on the Plan page to switch it back on.", payInstructions(),
      ]);
      out.suspended.push(i.number);
    } else if (now.getTime() < pauseAt && (r.status === "trial" || r.status === "active")) {
      await db.from("restaurants").update({ status: "overdue" }).eq("id", i.restaurant_id);
      await audit(SYSTEM, "restaurant_update", i.restaurant_id, { status: { from: r.status, to: "overdue" }, why: `invoice ${i.number} unpaid` });
      await emailOwners(i.restaurant_id, `Payment overdue — invoice ${i.number}`, [
        `Invoice ${i.number} (${money(Number(i.amount), i.currency)}) was due ${date(i.due_at)}.`,
        `Please pay by ${date(new Date(pauseAt).toISOString())} to keep taking orders online.`, payInstructions(),
      ]);
      out.overdue.push(i.number);
    }
  }
  return out;
}

/** Marks the invoice paid once confirmed payments cover it; moves paid_until on and reactivates the restaurant. */
async function settle(invoiceId: string, by: Who) {
  const db = supabaseAdmin();
  const { data: inv } = await db.from("invoices").select("*").eq("id", invoiceId).single();
  if (!inv || inv.status !== "open") return;
  const { data: paid } = await db.from("payments").select("amount").eq("invoice_id", invoiceId).eq("status", "confirmed");
  const total = (paid ?? []).reduce((n, p) => n + Number(p.amount), 0);
  if (total + 0.005 < Number(inv.amount)) return;
  await db.from("invoices").update({ status: "paid", paid_at: new Date().toISOString() }).eq("id", invoiceId);
  const { data: r } = await db.from("restaurants").select("status, paid_until").eq("id", inv.restaurant_id).single();
  const patch: Record<string, unknown> = {};
  if (inv.period_end && (!r?.paid_until || Date.parse(inv.period_end) > Date.parse(r.paid_until))) patch.paid_until = inv.period_end;
  const { count } = await db.from("invoices").select("id", { count: "exact", head: true }).eq("restaurant_id", inv.restaurant_id).eq("status", "open").lt("due_at", new Date().toISOString());
  if (r && ["trial", "overdue", "suspended"].includes(r.status) && !count) patch.status = "active";
  if (Object.keys(patch).length) {
    await db.from("restaurants").update(patch).eq("id", inv.restaurant_id);
    if (patch.status) await audit(by, "restaurant_update", inv.restaurant_id, { status: { from: r!.status, to: "active" }, why: `invoice ${inv.number} paid` });
  }
  await audit(by, "invoice_paid", inv.restaurant_id, { number: inv.number });
}

/** Platform records a payment it received (confirmed straight away). */
export async function recordPayment(invoiceId: string, p: { amount: number; method: Method; reference: string; note?: string; paid_at?: string }, by: Who) {
  const db = supabaseAdmin();
  const { data: inv } = await db.from("invoices").select("id, restaurant_id, number, status").eq("id", invoiceId).maybeSingle();
  if (!inv) return "Invoice not found";
  if (inv.status !== "open") return "This invoice isn't open";
  const { error } = await db.from("payments").insert({ invoice_id: inv.id, restaurant_id: inv.restaurant_id, amount: p.amount, method: p.method, reference: p.reference, note: p.note ?? "", status: "confirmed", confirmed_by: by.email, paid_at: p.paid_at ?? new Date().toISOString() });
  if (error) return "Could not save the payment";
  await audit(by, "payment_record", inv.restaurant_id, { number: inv.number, amount: p.amount, method: p.method, reference: p.reference });
  await settle(inv.id, by);
  return null;
}

/** The restaurant says it has paid: saved as pending until the platform confirms it. */
export async function reportPayment(rid: string, invoiceId: string, p: { amount: number; method: Method; reference: string; note?: string }, by: Who) {
  const db = supabaseAdmin();
  const { data: inv } = await db.from("invoices").select("id, number, status").eq("id", invoiceId).eq("restaurant_id", rid).maybeSingle();
  if (!inv) return "Invoice not found";
  if (inv.status !== "open") return "This invoice isn't open";
  const { error } = await db.from("payments").insert({ invoice_id: inv.id, restaurant_id: rid, amount: p.amount, method: p.method, reference: p.reference, note: p.note ?? "", status: "pending", reported_by: by.email });
  if (error) return "Could not save";
  await audit(by, "payment_report", rid, { number: inv.number, amount: p.amount, method: p.method, reference: p.reference });
  return null;
}

export async function reviewPayment(paymentId: string, ok: boolean, by: Who) {
  const db = supabaseAdmin();
  const { data: p } = await db.from("payments").update({ status: ok ? "confirmed" : "rejected", confirmed_by: by.email }).eq("id", paymentId).eq("status", "pending").select("invoice_id, restaurant_id, amount, reference").maybeSingle();
  if (!p) return "Payment not found or already checked";
  await audit(by, ok ? "payment_confirm" : "payment_reject", p.restaurant_id, { amount: Number(p.amount), reference: p.reference });
  if (ok) await settle(p.invoice_id, by);
  return null;
}

export async function voidInvoice(id: string, by: Who) {
  const { data } = await supabaseAdmin().from("invoices").update({ status: "void" }).eq("id", id).eq("status", "open").select("number, restaurant_id").maybeSingle();
  if (!data) return "Only open invoices can be voided";
  await audit(by, "invoice_void", data.restaurant_id, { number: data.number });
  return null;
}

/** A one-off invoice made by hand in the portal (set-up fee, extra work, …). */
export async function manualInvoice(rid: string, x: { description: string; amount: number; currency: string; due_at: string }, by: Who) {
  const { data, error } = await supabaseAdmin().from("invoices").insert({ number: await newNumber(), restaurant_id: rid, description: x.description, amount: x.amount, currency: x.currency, due_at: x.due_at, created_by: by.email }).select("number").single();
  if (error) return "Could not create the invoice";
  await audit(by, "invoice_issue", rid, { number: data.number, amount: x.amount, currency: x.currency, due: x.due_at, manual: true });
  return null;
}

export type InvoiceRow = Invoice & { restaurant: string; payments: Payment[] };

export async function listInvoices(rid?: string, limit = 300): Promise<InvoiceRow[]> {
  const db = supabaseAdmin();
  let q = db.from("invoices").select("*, restaurants(name), payments(*)").order("issued_at", { ascending: false }).limit(limit);
  if (rid) q = q.eq("restaurant_id", rid);
  const { data } = await q;
  return (data ?? []).map((i) => ({
    ...(num(i) as unknown as Invoice),
    restaurant: (i.restaurants as unknown as { name: string } | null)?.name ?? "",
    payments: ((i.payments ?? []) as Payment[]).map((p) => num(p) as Payment).sort((a, b) => a.created_at.localeCompare(b.created_at)),
  }));
}

export async function getInvoice(id: string, rid?: string): Promise<InvoiceRow | null> {
  const db = supabaseAdmin();
  let q = db.from("invoices").select("*, restaurants(name), payments(*)").eq("id", id);
  if (rid) q = q.eq("restaurant_id", rid);
  const { data: i } = await q.maybeSingle();
  if (!i) return null;
  return { ...(num(i) as unknown as Invoice), restaurant: (i.restaurants as unknown as { name: string } | null)?.name ?? "", payments: ((i.payments ?? []) as Payment[]).map((p) => num(p) as Payment) };
}

/** The restaurant's oldest unpaid invoice past its due date (for the red bar on staff screens), or null. */
export async function overdueFor(rid: string) {
  const { data } = await supabaseAdmin().from("invoices").select("number, due_at").eq("restaurant_id", rid).eq("status", "open").lt("due_at", new Date().toISOString()).order("due_at").limit(1).maybeSingle();
  return data ? { ...data, pauseAt: pauseDate(data) } : null;
}

/** BILLING_PAY_INSTRUCTIONS with "\n" written as new lines (handy in one-line env settings). */
export const payInstructions = (): string => (process.env.BILLING_PAY_INSTRUCTIONS || "").replace(/\\n/g, "\n");

// ============================================================== paying invoices by card (migration 027)
export const billingCardAvailable = () => getBillingProvider() !== null;

/** Starts a hosted card checkout for the invoice's balance; returns the provider's page to send the owner to. */
export async function startInvoiceCheckout(rid: string, invoiceId: string, origin: string, by: Who): Promise<{ url: string } | { error: string }> {
  const provider = getBillingProvider();
  if (!provider) return { error: "Card payments aren't set up" };
  const inv = await getInvoice(invoiceId, rid);
  if (!inv) return { error: "Invoice not found" };
  if (inv.status !== "open") return { error: "This invoice isn't open" };
  const paid = inv.payments.filter((p) => p.status === "confirmed").reduce((n, p) => n + p.amount, 0);
  const balance = Math.round((inv.amount - paid) * 100) / 100;
  if (balance <= 0) return { error: "Nothing left to pay" };
  const db = supabaseAdmin();
  const { data: co, error } = await db.from("invoice_checkouts").insert({ invoice_id: inv.id, restaurant_id: rid, provider: provider.name, amount: balance, currency: inv.currency, started_by: by.email }).select("id").single();
  if (error || !co) return { error: "Could not start the payment" };
  try {
    const back = `${origin}/admin/plan`;
    const { ref, redirectUrl } = await provider.createCheckout({
      orderId: co.id, orderNo: 0, amount: balance, currency: inv.currency,
      description: `${inv.number} — ${inv.description}`.slice(0, 200),
      successUrl: `${back}?checkout=${co.id}`, cancelUrl: `${back}?checkout=${co.id}&cancelled=1`,
    });
    await db.from("invoice_checkouts").update({ ref }).eq("id", co.id);
    await audit(by, "card_checkout", rid, { number: inv.number, amount: balance, currency: inv.currency });
    return { url: redirectUrl };
  } catch (e) {
    console.error("billing checkout", e);
    await db.from("invoice_checkouts").update({ status: "failed" }).eq("id", co.id);
    return { error: "The card payment page couldn't be opened. Please try again or pay another way." };
  }
}

/** Asks the provider about a checkout; once paid, adds the card payment to the invoice (only once). */
export async function syncInvoiceCheckout(id: string): Promise<"paid" | "pending" | "failed" | null> {
  const provider = getBillingProvider();
  const db = supabaseAdmin();
  const { data: co } = await db.from("invoice_checkouts").select("*").eq("id", id).maybeSingle();
  if (!co) return null;
  if (co.status !== "started") return co.status;
  if (!provider || !co.ref) return "pending";
  const result = await provider.check(co.ref);
  if (result === "failed") await db.from("invoice_checkouts").update({ status: "failed" }).eq("id", id).eq("status", "started");
  if (result !== "paid") return result;
  // claim it first, so two calls at once add only one payment
  const { data: claimed } = await db.from("invoice_checkouts").update({ status: "paid", paid_at: new Date().toISOString() }).eq("id", id).eq("status", "started").select("id").maybeSingle();
  if (!claimed) return "paid";
  const card = { userId: null, email: "card" };
  const { data: inv } = await db.from("invoices").select("status, number").eq("id", co.invoice_id).single();
  if (inv?.status === "open") {
    await db.from("payments").insert({ invoice_id: co.invoice_id, restaurant_id: co.restaurant_id, amount: co.amount, method: "card", reference: co.ref, status: "confirmed", reported_by: co.started_by, confirmed_by: "card" });
    await audit(card, "payment_record", co.restaurant_id, { number: inv.number, amount: Number(co.amount), method: "card", reference: co.ref });
    await settle(co.invoice_id, card);
  } else {
    // paid twice or paid after being voided: keep a record so it can be refunded
    await audit(card, "card_paid_closed_invoice", co.restaurant_id, { number: inv?.number, amount: Number(co.amount), reference: co.ref });
  }
  return "paid";
}

export async function syncInvoiceCheckoutByRef(ref: string) {
  const { data } = await supabaseAdmin().from("invoice_checkouts").select("id").eq("ref", ref).maybeSingle();
  return data ? syncInvoiceCheckout(data.id) : null;
}

/** Card checkouts still open from the last two days (for the daily job, in case a webhook was missed). */
export async function syncOpenCheckouts() {
  const since = new Date(Date.now() - 2 * DAY).toISOString();
  const { data } = await supabaseAdmin().from("invoice_checkouts").select("id").eq("status", "started").not("ref", "is", null).gte("created_at", since);
  let paid = 0;
  for (const c of data ?? []) if ((await syncInvoiceCheckout(c.id)) === "paid") paid++;
  return paid;
}
