"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export type AiLine = { item_id: string; name: string; qty: number; choice_ids: string[]; options: { group: string; name: string; price: number }[]; extra: number; needs_choice?: string; note?: string };
export type AiOrder = { lines: AiLine[]; customer: { name: string; phone: string; address: string; order_type: "delivery" | "pickup" | "" }; notes: string; unmatched: string[] };

/** POS: paste a customer's message → the AI reads the order → staff check it and add it. */
export default function PasteOrder({ onApply, onClose }: { onApply: (o: AiOrder) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<AiOrder | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  async function read(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setRes(null);
    const r = await fetch("/api/admin/ai/parse-order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }).catch(() => null);
    const x = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r || !r.ok) return setErr(x.error || "No internet — try again");
    setRes(x as AiOrder);
  }

  const c = res?.customer;
  if (!mounted) return null;
  // rendered outside the POS form (a form can't sit inside another form)
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-label="Paste a customer's message" data-testid="paste-order">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl sm:rounded-2xl">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-bold">✨ Paste a customer&apos;s message</h2>
          <button type="button" className="text-2xl leading-none text-muted" onClick={onClose} aria-label="Close">×</button>
        </div>
        <form onSubmit={read} className="space-y-2">
          <textarea className="input min-h-32 text-sm" autoFocus required aria-label="Customer's message" value={text} onChange={(e) => setText(e.target.value)}
            placeholder={"e.g.\n2 zinger burger, 1 large fries, no mayo\nAli 0300 1234567\nHouse 12, Block 5 Gulshan"} />
          <button className="btn w-full" disabled={busy || text.trim().length < 3}>{busy ? "Reading…" : "Read the order"}</button>
        </form>
        {err && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</p>}
        {res && (
          <div className="mt-3 space-y-2 text-sm" data-testid="paste-result">
            {res.lines.length ? (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {res.lines.map((l, i) => (
                  <li key={i} className="px-3 py-2" data-testid="paste-line">
                    <b>{l.qty}× {l.name}</b>
                    {l.options.length > 0 && <span className="text-muted"> · {l.options.map((o) => o.name).join(", ")}</span>}
                    {l.note && <span className="text-muted"> · “{l.note}”</span>}
                    {l.needs_choice && <div className="text-xs text-amber-700">Needs a choice — you&apos;ll be asked: {l.needs_choice}</div>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-muted">No dishes found in that message.</p>}
            {c && (c.name || c.phone || c.address || c.order_type) && (
              <p className="rounded-lg bg-paper px-3 py-2" data-testid="paste-customer">
                {[c.name, c.phone, c.order_type === "pickup" ? "Pickup" : c.order_type === "delivery" ? "Delivery" : "", c.address].filter(Boolean).join(" · ")}
              </p>
            )}
            {res.notes && <p className="text-muted">Note: {res.notes}</p>}
            {res.unmatched.length > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900" data-testid="paste-unmatched">Couldn&apos;t match: {res.unmatched.join("; ")} — add these by hand.</p>}
            <p className="text-xs text-muted">AI can make mistakes — check the order before placing it.</p>
            <button type="button" className="btn w-full" disabled={!res.lines.length && !c?.phone && !c?.name} onClick={() => onApply(res)}>Add to the order</button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
