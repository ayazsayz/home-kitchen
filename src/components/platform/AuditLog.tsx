"use client";
import { useState } from "react";
import type { AuditRow } from "@/lib/support";
import type { Plan } from "@/lib/plans";

const ACTION: Record<string, string> = {
  support_start: "🛟 Logged in for support",
  support_end: "Ended support login",
  support_expired: "Support login ran out",
  support_removed: "Support login removed",
  restaurant_create: "Created restaurant",
  restaurant_update: "Changed restaurant",
  plan_create: "Created plan",
  plan_update: "Changed plan",
  plan_delete: "Deleted plan",
  team_invite: "👤 Added to the team",
  sign_in: "Signed in to the portal",
  sign_in_failed: "⚠️ Sign-in code wrong",
  mfa_on: "🔒 Turned on two-step sign-in",
  team_update: "Changed team member",
  invoice_issue: "🧾 Invoice issued",
  invoice_paid: "✅ Invoice paid",
  invoice_void: "Invoice voided",
  payment_record: "Payment recorded",
  payment_report: "Restaurant reported a payment",
  payment_confirm: "Payment confirmed",
  payment_reject: "Payment rejected",
  card_checkout: "💳 Card payment started",
  card_paid_closed_invoice: "⚠️ Card paid for a closed invoice (refund?)",
  announcement_create: "📢 Published announcement",
  announcement_update: "Changed announcement",
  announcement_end: "Ended announcement",
  announcement_delete: "Deleted announcement",
};

/** Portal → Audit log: who did what, newest first, optionally for one restaurant. */
export default function AuditLog({ initial, restaurants, plans }: { initial: AuditRow[]; restaurants: { id: string; name: string }[]; plans: Plan[] }) {
  const [rows, setRows] = useState(initial);
  const [rid, setRid] = useState("");
  const name = (id: string | null) => restaurants.find((r) => r.id === id)?.name ?? "";
  const planName = (id: unknown) => plans.find((p) => p.id === id)?.name ?? String(id ?? "—");

  async function filter(id: string) {
    setRid(id);
    const d = await fetch(`/api/platform/audit${id ? `?restaurant=${id}` : ""}`).then((r) => r.json()).catch(() => null);
    if (d?.entries) setRows(d.entries);
  }

  function detail(r: AuditRow): string {
    const d = r.details as Record<string, unknown>;
    if (r.action === "support_start") return `Reason: ${d.reason}`;
    if (r.action === "support_removed" && d.removed_by) return `by the restaurant (${d.removed_by})`;
    if (r.action === "restaurant_update") {
      return Object.entries(d).map(([k, v]) => {
        const c = v as { from: unknown; to: unknown };
        const show = (x: unknown) => (k === "plan_id" ? planName(x) : k === "trial_ends_at" || k === "paid_until" ? (x ? String(x).slice(0, 10) : "—") : String(x ?? "—"));
        if (k === "why") return String(v);
        return `${k === "plan_id" ? "plan" : k.replace("_", " ")}: ${show(c.from)} → ${show(c.to)}`;
      }).join(" · ");
    }
    if (r.action === "sign_in") return d.two_step ? "with two-step code" : "password only";
    if (r.action === "team_invite") return `${d.email} as ${d.role}${d.new_login ? " (new login)" : ""}`;
    if (r.action === "team_update") return [d.email, ...Object.entries(d).filter(([k]) => k !== "email").map(([k, v]) => (typeof v === "object" && v ? `${k}: ${(v as { from: unknown }).from} → ${(v as { to: unknown }).to}` : `${k} ${v}`))].join(" · ");
    if (r.action === "restaurant_create") return `${d.slug} · ${d.status} · owner ${d.owner}`;
    if (r.action.startsWith("plan_")) return String(d.plan ?? "");
    if (r.action.startsWith("announcement_")) return String(d.title ?? "");
    if (r.action.startsWith("invoice_") || r.action.startsWith("payment_") || r.action.startsWith("card_")) return [d.number, d.amount != null ? `${d.currency ?? ""} ${d.amount}`.trim() : "", d.method, d.reference].filter(Boolean).join(" · ");
    return "";
  }

  return (
    <section className="space-y-3" data-testid="audit-log">
      <label className="flex items-center gap-2 text-sm">Restaurant
        <select className="input !min-h-0 !w-auto !py-1" value={rid} onChange={(e) => filter(e.target.value)} aria-label="Filter by restaurant">
          <option value="">All</option>
          {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr className="border-b border-line">
              <th className="p-3 font-medium">When</th>
              <th className="p-3 font-medium">Who</th>
              <th className="p-3 font-medium">What</th>
              <th className="p-3 font-medium">Restaurant</th>
              <th className="p-3 font-medium">Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-0" data-testid="audit-row">
                <td className="whitespace-nowrap p-3">{new Date(r.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</td>
                <td className="p-3">{r.admin_email}</td>
                <td className="p-3">{ACTION[r.action] ?? r.action}</td>
                <td className="p-3">{name(r.restaurant_id)}</td>
                <td className="p-3 text-xs text-muted">{detail(r)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td className="p-3 text-muted" colSpan={5}>Nothing yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">Entries can&apos;t be changed or deleted. Shows the latest 200.</p>
    </section>
  );
}
