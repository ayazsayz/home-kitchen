"use client";
import { useState } from "react";
import type { InvoiceRow } from "@/lib/billing";

const METHODS: [string, string][] = [["bank", "Bank transfer"], ["jazzcash", "JazzCash"], ["easypaisa", "Easypaisa"], ["cash", "Cash"], ["card", "Card"], ["other", "Other"]];
const LABEL = Object.fromEntries(METHODS);
const money = (n: number, c: string) => `${c} ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const d = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const overdue = (i: InvoiceRow) => i.status === "open" && Date.parse(i.due_at) < Date.now();
type Filter = "open" | "overdue" | "paid" | "void" | "all";
const json = { "content-type": "application/json" };

/** Portal → Billing: invoices, payments to check, record payments, one-off invoices, run the billing job. */
export default function BillingTab({ initial, restaurants, card = false, canEdit = true }: { initial: InvoiceRow[]; restaurants: { id: string; name: string; currency: string }[]; card?: boolean; canEdit?: boolean }) {
  const [list, setList] = useState(initial);
  const [filter, setFilter] = useState<Filter>("open");
  const [pay, setPay] = useState<{ id: string; amount: string; method: string; reference: string } | null>(null);
  const [nw, setNw] = useState<{ restaurant_id: string; description: string; amount: string; currency: string; due_at: string } | null>(null);
  const [msg, setMsg] = useState("");

  const reload = async () => {
    const x = await fetch("/api/platform/invoices").then((r) => r.json()).catch(() => null);
    if (x?.invoices) setList(x.invoices);
  };
  const call = async (url: string, method: string, body?: object) => {
    setMsg("");
    const r = await fetch(url, { method, headers: json, body: body ? JSON.stringify(body) : undefined });
    const x = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg(x.error || "Something went wrong");
      return null;
    }
    await reload();
    return x;
  };

  const pending = list.flatMap((i) => i.payments.filter((p) => p.status === "pending").map((p) => ({ p, i })));
  const shown = list.filter((i) => filter === "all" || (filter === "overdue" ? overdue(i) : i.status === filter));
  const owed = list.filter((i) => i.status === "open").reduce<Record<string, number>>((m, i) => ({ ...m, [i.currency]: (m[i.currency] ?? 0) + i.amount }), {});

  return (
    <section className="space-y-4" data-testid="billing-tab">
      <div className="flex flex-wrap items-center gap-2">
        {canEdit && <>
        <button className="btn" onClick={async () => {
          const x = await call("/api/platform/billing/run", "POST");
          if (x) setMsg(`Billing run: ${x.issued.length} invoice(s) issued, ${x.overdue.length} marked overdue, ${x.suspended.length} paused.`);
        }}>Run billing now</button>
        <button className="btn-ghost" onClick={() => setNw({ restaurant_id: restaurants[0]?.id ?? "", description: "", amount: "", currency: restaurants[0]?.currency || "PKR", due_at: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10) })}>+ One-off invoice</button>
        </>}
        <span className="text-xs text-muted" data-testid="card-status" title="BILLING_PAYMENT_PROVIDER">{card ? "💳 Card payments on" : "Card payments off"}</span>
        <span className="ms-auto text-sm text-muted">Unpaid: <b>{Object.entries(owed).map(([c, n]) => money(n, c)).join(" · ") || "nothing"}</b></span>
      </div>
      {msg && <p className="rounded-lg bg-paper px-3 py-2 text-sm" role="status" data-testid="billing-msg">{msg}</p>}

      {nw && (
        <form className="card grid gap-3 p-4 sm:grid-cols-5" data-testid="new-invoice" onSubmit={async (e) => {
          e.preventDefault();
          if (await call("/api/platform/invoices", "POST", { ...nw, amount: Number(nw.amount) })) setNw(null);
        }}>
          <label className="block sm:col-span-2"><span className="label">Restaurant</span>
            <select id="ni-restaurant" className="input" value={nw.restaurant_id} onChange={(e) => setNw({ ...nw, restaurant_id: e.target.value, currency: restaurants.find((r) => r.id === e.target.value)?.currency || nw.currency })}>
              {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <label className="block sm:col-span-3"><span className="label">For</span><input id="ni-desc" className="input" required placeholder="e.g. Set-up and menu entry" value={nw.description} onChange={(e) => setNw({ ...nw, description: e.target.value })} /></label>
          <label className="block"><span className="label">Amount</span><input id="ni-amount" type="number" min={1} step="any" required className="input" value={nw.amount} onChange={(e) => setNw({ ...nw, amount: e.target.value })} /></label>
          <label className="block"><span className="label">Currency</span><input className="input" value={nw.currency} onChange={(e) => setNw({ ...nw, currency: e.target.value })} /></label>
          <label className="block"><span className="label">Due</span><input id="ni-due" type="date" required className="input" value={nw.due_at} onChange={(e) => setNw({ ...nw, due_at: e.target.value })} /></label>
          <div className="flex items-end gap-2 sm:col-span-2">
            <button className="btn">Create invoice</button>
            <button type="button" className="btn-ghost" onClick={() => call("/api/platform/invoices", "POST", { restaurant_id: nw.restaurant_id, next: true }).then((x) => x && setNw(null))}>Next plan period instead</button>
            <button type="button" className="btn-ghost" onClick={() => setNw(null)}>Cancel</button>
          </div>
        </form>
      )}

      {pending.length > 0 && (
        <div className="card space-y-2 p-4" data-testid="pending-payments">
          <h2 className="font-bold">Payments to check</h2>
          {pending.map(({ p, i }) => (
            <div key={p.id} className="flex flex-wrap items-center gap-3 text-sm" data-testid="pending-payment">
              <span><b>{i.restaurant}</b> says they paid <b>{money(p.amount, i.currency)}</b> for {i.number} by {LABEL[p.method] ?? p.method}{p.reference && <> · ref <span className="font-mono">{p.reference}</span></>} ({p.reported_by}, {d(p.created_at)})</span>
              {canEdit && <><button className="text-ok underline" onClick={() => call(`/api/platform/payments/${p.id}`, "PATCH", { action: "confirm" })}>Confirm</button>
              <button className="text-red-700 underline" onClick={() => call(`/api/platform/payments/${p.id}`, "PATCH", { action: "reject" })}>Reject</button></>}
            </div>
          ))}
        </div>
      )}

      <nav className="flex gap-2 text-sm" aria-label="Invoice filter">
        {(["open", "overdue", "paid", "void", "all"] as Filter[]).map((f) => (
          <button key={f} className={`rounded-lg px-3 py-1 ${filter === f ? "bg-brand/10 text-brand-dark" : "text-muted"}`} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)}</button>
        ))}
      </nav>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm" data-testid="invoices">
          <thead className="text-left text-muted">
            <tr className="border-b border-line"><th className="p-3 font-medium">Invoice</th><th className="p-3 font-medium">Restaurant</th><th className="p-3 font-medium">For</th><th className="p-3 text-right font-medium">Amount</th><th className="p-3 font-medium">Due</th><th className="p-3 font-medium">Status</th><th className="p-3" /></tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.id} className="border-b border-line align-top last:border-0" data-testid="invoice">
                <td className="p-3 font-mono"><a className="text-brand underline" href={`/platform/invoice/${i.id}`}>{i.number}</a></td>
                <td className="p-3">{i.restaurant}</td>
                <td className="p-3 text-xs">{i.description}</td>
                <td className="p-3 text-right">{money(i.amount, i.currency)}</td>
                <td className="whitespace-nowrap p-3">{d(i.due_at)}</td>
                <td className="p-3">{i.status === "paid" ? <span className="text-ok">Paid {d(i.paid_at)}</span> : i.status === "void" ? <span className="text-muted">Void</span> : overdue(i) ? <span className="font-semibold text-red-700">Overdue</span> : "Open"}</td>
                <td className="whitespace-nowrap p-3 text-right">
                  {canEdit && i.status === "open" && (pay?.id === i.id ? (
                    <form className="space-y-2 text-left" data-testid="record-payment" onSubmit={async (e) => {
                      e.preventDefault();
                      if (await call(`/api/platform/invoices/${i.id}/payments`, "POST", { amount: Number(pay.amount), method: pay.method, reference: pay.reference })) setPay(null);
                    }}>
                      <input className="input" type="number" min={1} step="any" required aria-label="Amount received" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
                      <select className="input" aria-label="Method" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                      <input className="input" placeholder="Reference" aria-label="Payment reference" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} />
                      <div className="flex gap-2"><button className="btn">Save</button><button type="button" className="btn-ghost" onClick={() => setPay(null)}>Cancel</button></div>
                    </form>
                  ) : (
                    <>
                      <button className="text-brand underline" onClick={() => setPay({ id: i.id, amount: String(i.amount - i.payments.filter((p) => p.status === "confirmed").reduce((n, p) => n + p.amount, 0)), method: "bank", reference: "" })}>Record payment</button>
                      <button className="ms-3 text-muted underline" onClick={() => confirm(`Void ${i.number}?`) && call(`/api/platform/invoices/${i.id}`, "PATCH", { action: "void" })}>Void</button>
                    </>
                  ))}
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="p-3 text-muted">No invoices here.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
