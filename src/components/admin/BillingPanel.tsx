"use client";
import { useState } from "react";

type Pay = { id: string; amount: number; method: string; reference: string; status: string; created_at: string };
type Inv = { id: string; number: string; description: string; amount: number; currency: string; status: string; due_at: string; overdue: boolean; pauseAt: string; payments: Pay[] };
const METHODS: [string, string][] = [["bank", "Bank transfer"], ["jazzcash", "JazzCash"], ["easypaisa", "Easypaisa"], ["cash", "Cash"], ["card", "Card"], ["other", "Other"]];
const money = (n: number, c: string) => `${c} ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** Plan page → Billing: invoices, how to pay, and "I've paid" (owner). */
export default function BillingPanel({ invoices, paidUntil, canReport, payInstructions, tz, canPayByCard = false }: { invoices: Inv[]; paidUntil: string | null; canReport: boolean; payInstructions: string; tz: string; canPayByCard?: boolean }) {
  // the restaurant's time zone, so the server and the browser show the same dates
  const d = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: tz });
  const [list, setList] = useState(invoices);
  const [open, setOpen] = useState<string | null>(null);
  const [f, setF] = useState({ amount: "", method: "bank", reference: "" });
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [paying, setPaying] = useState<string | null>(null);

  async function payByCard(inv: Inv) {
    setErr("");
    setPaying(inv.id);
    const r = await fetch("/api/admin/billing/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invoice_id: inv.id }) });
    const x = await r.json().catch(() => ({}));
    if (r.ok && x.url) return void (window.location.href = x.url);
    setPaying(null);
    setErr(x.error || "Could not open the card payment page");
  }

  async function report(inv: Inv, e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    const r = await fetch("/api/admin/billing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invoice_id: inv.id, ...f, amount: Number(f.amount) }) });
    const x = await r.json().catch(() => ({}));
    if (!r.ok) return setMsg(x.error || "Could not send");
    setList((l) => l.map((i) => (i.id === inv.id ? { ...i, payments: [...i.payments, { id: "new", amount: Number(f.amount), method: f.method, reference: f.reference, status: "pending", created_at: new Date().toISOString() }] } : i)));
    setOpen(null);
    setMsg("Thanks — we'll confirm your payment shortly.");
  }

  const due = list.filter((i) => i.status === "open");
  return (
    <section className="space-y-3" data-testid="billing">
      <h2 className="text-lg font-bold">Billing</h2>
      {paidUntil && <p className="text-sm text-muted" data-testid="paid-until">Paid until {d(paidUntil)}</p>}
      {err && <p className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700" role="alert">{err}</p>}
      {msg && <p className="rounded-xl bg-emerald-50 px-4 py-2 text-sm text-emerald-900" role="status">{msg}</p>}
      {due.length > 0 && payInstructions && (
        <div className="rounded-xl bg-paper p-4 text-sm"><div className="mb-1 font-semibold">How to pay</div><div className="whitespace-pre-line">{payInstructions}</div></div>
      )}
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr className="border-b border-line"><th className="p-3 font-medium">Invoice</th><th className="p-3 font-medium">For</th><th className="p-3 text-right font-medium">Amount</th><th className="p-3 font-medium">Due</th><th className="p-3 font-medium">Status</th><th className="p-3" /></tr>
          </thead>
          <tbody>
            {list.map((i) => {
              const pending = i.payments.some((p) => p.status === "pending");
              return (
                <tr key={i.id} className="border-b border-line align-top last:border-0" data-testid="invoice-row">
                  <td className="p-3 font-mono"><a className="text-brand underline" href={`/admin/plan/invoice/${i.id}`}>{i.number}</a></td>
                  <td className="p-3">{i.description}</td>
                  <td className="p-3 text-right">{money(i.amount, i.currency)}</td>
                  <td className="p-3 whitespace-nowrap">{d(i.due_at)}</td>
                  <td className="p-3">
                    {i.status === "paid" ? <span className="text-ok">Paid</span> : i.status === "void" ? <span className="text-muted">Cancelled</span>
                      : pending ? <span className="text-sky-700">Payment being checked</span>
                      : i.overdue ? <span className="font-semibold text-red-700">Overdue — pay by {d(i.pauseAt)}</span> : <span className="text-amber-700">Due</span>}
                  </td>
                  <td className="p-3 text-right">
                    {canReport && i.status === "open" && !pending && (open === i.id ? (
                      <form onSubmit={(e) => report(i, e)} className="space-y-2 text-left" data-testid="report-form">
                        <input className="input" type="number" min={1} step="any" required placeholder="Amount paid" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} aria-label="Amount paid" />
                        <select className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} aria-label="How you paid">
                          {METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                        </select>
                        <input className="input" placeholder="Transaction / reference no." value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} aria-label="Reference" />
                        <div className="flex gap-2"><button className="btn">Send</button><button type="button" className="btn-ghost" onClick={() => setOpen(null)}>Cancel</button></div>
                      </form>
                    ) : (
                      <span className="flex flex-col items-end gap-1">
                      {canPayByCard && <button className="btn whitespace-nowrap !py-1" disabled={paying === i.id} onClick={() => payByCard(i)}>{paying === i.id ? "Opening…" : "💳 Pay by card"}</button>}
                      <button className="whitespace-nowrap text-brand underline" onClick={() => { setOpen(i.id); setF({ amount: String(i.amount), method: "bank", reference: "" }); setMsg(""); }}>I&apos;ve paid</button>
                      </span>
                    ))}
                  </td>
                </tr>
              );
            })}
            {!list.length && <tr><td colSpan={6} className="p-3 text-muted">No invoices yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
