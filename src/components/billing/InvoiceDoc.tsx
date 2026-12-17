import type { InvoiceRow } from "@/lib/billing";
import { METHOD_LABEL, isOverdue, payInstructions } from "@/lib/billing";
import PrintButton from "./PrintButton";

const money = (n: number, c: string) => `${c} ${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const d = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");

/** A printable invoice (A4). Used on the restaurant's Plan page and in the portal. */
export default function InvoiceDoc({ inv, back }: { inv: InvoiceRow; back: string }) {
  const company = process.env.BILLING_COMPANY || "Restaurant platform";
  const address = process.env.BILLING_ADDRESS || "";
  const pay = payInstructions();
  const paid = inv.payments.filter((p) => p.status === "confirmed").reduce((n, p) => n + p.amount, 0);
  const status = inv.status === "void" ? "VOID" : inv.status === "paid" ? "PAID" : isOverdue(inv) ? "OVERDUE" : "DUE";
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="no-print flex justify-between">
        <a href={back} className="text-brand underline">← Back</a>
        <PrintButton />
      </div>
      <article className="invoice-doc card space-y-6 bg-white p-8 text-ink" data-testid="invoice-doc">
        <header className="flex flex-wrap justify-between gap-4">
          <div>
            <div className="text-2xl font-bold">{company}</div>
            {address && <div className="whitespace-pre-line text-sm text-muted">{address}</div>}
          </div>
          <div className="text-right">
            <div className="text-xl font-bold">INVOICE</div>
            <div className="font-mono" data-testid="invoice-number">{inv.number}</div>
            <div className={`mt-1 inline-block rounded px-2 py-0.5 text-sm font-bold ${status === "PAID" ? "bg-emerald-100 text-emerald-800" : status === "OVERDUE" ? "bg-red-100 text-red-800" : status === "VOID" ? "bg-line text-muted" : "bg-amber-100 text-amber-900"}`} data-testid="invoice-status">{status}</div>
          </div>
        </header>
        <section className="grid grid-cols-2 gap-4 text-sm">
          <div><div className="text-muted">Billed to</div><div className="font-semibold">{inv.restaurant}</div></div>
          <div className="text-right">
            <div><span className="text-muted">Issued:</span> {d(inv.issued_at)}</div>
            <div><span className="text-muted">Due:</span> {d(inv.due_at)}</div>
            {inv.paid_at && <div><span className="text-muted">Paid:</span> {d(inv.paid_at)}</div>}
          </div>
        </section>
        <table className="w-full text-sm">
          <thead><tr className="border-b border-ink text-left"><th className="py-2">Description</th><th className="py-2 text-right">Amount</th></tr></thead>
          <tbody>
            <tr className="border-b border-line"><td className="py-3">{inv.description}</td><td className="py-3 text-right">{money(inv.amount, inv.currency)}</td></tr>
          </tbody>
          <tfoot>
            <tr><td className="pt-3 text-right font-semibold">Total</td><td className="pt-3 text-right text-lg font-bold">{money(inv.amount, inv.currency)}</td></tr>
            {paid > 0 && <tr><td className="text-right text-muted">Paid</td><td className="text-right">{money(paid, inv.currency)}</td></tr>}
            {inv.status === "open" && paid > 0 && <tr><td className="text-right font-semibold">Balance</td><td className="text-right font-semibold">{money(Math.max(0, inv.amount - paid), inv.currency)}</td></tr>}
          </tfoot>
        </table>
        {inv.payments.some((p) => p.status === "confirmed") && (
          <section className="text-sm">
            <div className="mb-1 font-semibold">Payments</div>
            {inv.payments.filter((p) => p.status === "confirmed").map((p) => (
              <div key={p.id}>{d(p.paid_at)} · {METHOD_LABEL[p.method]} {p.reference && `· ${p.reference}`} · {money(p.amount, inv.currency)}</div>
            ))}
          </section>
        )}
        {inv.status === "open" && pay && (
          <section className="rounded-lg bg-paper p-4 text-sm"><div className="mb-1 font-semibold">How to pay</div><div className="whitespace-pre-line">{pay}</div></section>
        )}
      </article>
    </div>
  );
}
