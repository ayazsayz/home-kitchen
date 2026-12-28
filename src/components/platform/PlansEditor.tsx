"use client";
import { useState } from "react";
import { FEATURES, type Plan } from "@/lib/plans";

type Draft = Omit<Plan, "id" | "max_branches" | "max_staff" | "max_orders_month" | "max_menu_items" | "max_ai_month" | "price_monthly" | "price_yearly"> & {
  id?: string; price_monthly: string; price_yearly: string;
  max_branches: string; max_staff: string; max_orders_month: string; max_menu_items: string; max_ai_month: string;
};
const str = (n: number | null) => (n == null ? "" : String(n));
const toDraft = (p: Plan): Draft => ({
  ...p, price_monthly: String(p.price_monthly), price_yearly: String(p.price_yearly),
  max_branches: str(p.max_branches), max_staff: str(p.max_staff), max_orders_month: str(p.max_orders_month), max_menu_items: str(p.max_menu_items), max_ai_month: str(p.max_ai_month ?? null),
});
const NEW: Draft = { code: "", name: "", currency: "PKR", price_monthly: "0", price_yearly: "0", max_branches: "1", max_staff: "5", max_orders_month: "", max_menu_items: "", max_ai_month: "", features: [], sort: 9, active: true };
const LIMIT_FIELDS: [keyof Draft, string][] = [["max_branches", "Branches"], ["max_staff", "Staff logins"], ["max_orders_month", "Orders / month"], ["max_menu_items", "Menu items"], ["max_ai_month", "AI requests / month"]];

/** Platform portal: the plans restaurants can be on — prices, limits and included screens. */
export default function PlansEditor({ plans, onChange, canEdit = true }: { plans: Plan[]; onChange: (p: Plan[]) => void; canEdit?: boolean }) {
  const [edit, setEdit] = useState<Draft | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    const d = await fetch("/api/platform/plans").then((r) => r.json()).catch(() => null);
    if (d?.plans) onChange(d.plans);
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!edit) return;
    setBusy(true);
    setErr("");
    const r = await fetch(edit.id ? `/api/platform/plans/${edit.id}` : "/api/platform/plans", {
      method: edit.id ? "PUT" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(edit),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(d.error || "Could not save");
    setEdit(null);
    reload();
  }

  async function remove(p: Plan) {
    if (!confirm(`Delete the ${p.name} plan?`)) return;
    const r = await fetch(`/api/platform/plans/${p.id}`, { method: "DELETE" });
    if (!r.ok) return alert((await r.json().catch(() => ({}))).error || "Could not delete");
    reload();
  }

  const e = edit;
  const set = (k: keyof Draft, v: unknown) => e && setEdit({ ...e, [k]: v });

  return (
    <section className="space-y-4" data-testid="plans-editor">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted">Changes apply to every restaurant on the plan straight away. Empty limit = unlimited.</p>
        {canEdit && <button className="btn" onClick={() => { setEdit({ ...NEW }); setErr(""); }}>+ New plan</button>}
      </div>

      {e && (
        <form onSubmit={save} className="card grid gap-3 p-4 sm:grid-cols-4" data-testid="plan-form">
          <h2 className="font-bold sm:col-span-4">{e.id ? `Edit ${e.name}` : "New plan"}</h2>
          <label className="block"><span className="label">Name</span><input id="pl-name" className="input" required value={e.name} onChange={(x) => set("name", x.target.value)} /></label>
          <label className="block"><span className="label">Code</span><input id="pl-code" className="input" required value={e.code} onChange={(x) => set("code", x.target.value.toLowerCase())} /></label>
          <label className="block"><span className="label">Price / month</span><input id="pl-monthly" type="number" min={0} className="input" value={e.price_monthly} onChange={(x) => set("price_monthly", x.target.value)} /></label>
          <label className="block"><span className="label">Price / year</span><input id="pl-yearly" type="number" min={0} className="input" value={e.price_yearly} onChange={(x) => set("price_yearly", x.target.value)} /></label>
          {LIMIT_FIELDS.map(([k, label]) => (
            <label key={k} className="block"><span className="label">{label}</span>
              <input id={`pl-${k}`} type="number" min={0} placeholder="Unlimited" className="input" value={e[k] as string} onChange={(x) => set(k, x.target.value)} />
            </label>
          ))}
          <fieldset className="sm:col-span-4">
            <legend className="label">Included screens</legend>
            <div className="grid gap-1 sm:grid-cols-3">
              {FEATURES.map((f) => (
                <label key={f.key} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={e.features.includes(f.key)} data-feature={f.key}
                    onChange={(x) => set("features", x.target.checked ? [...e.features, f.key] : e.features.filter((k) => k !== f.key))} />
                  {f.label}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="block"><span className="label">Currency</span><input className="input" value={e.currency} onChange={(x) => set("currency", x.target.value)} /></label>
          <label className="block"><span className="label">Order in list</span><input type="number" className="input" value={e.sort} onChange={(x) => set("sort", Number(x.target.value))} /></label>
          <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={e.active} onChange={(x) => set("active", x.target.checked)} /> Offered to new restaurants</label>
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-4" role="alert">{err}</p>}
          <div className="flex gap-2 sm:col-span-4">
            <button className="btn" disabled={busy}>{busy ? "Saving…" : "Save plan"}</button>
            <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm" data-testid="plans-list">
          <thead className="text-left text-muted">
            <tr className="border-b border-line">
              <th className="p-3 font-medium">Plan</th>
              <th className="p-3 text-right font-medium">Month</th>
              <th className="p-3 text-right font-medium">Year</th>
              {LIMIT_FIELDS.map(([k, l]) => <th key={k} className="p-3 text-right font-medium">{l}</th>)}
              <th className="p-3 font-medium">Screens</th>
              <th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {plans.map((p) => (
              <tr key={p.id} className="border-b border-line last:border-0" data-testid="plan-row">
                <td className="p-3"><b>{p.name}</b> <span className="text-xs text-muted">{p.code}{p.active ? "" : " · not offered"}</span></td>
                <td className="p-3 text-right">{p.currency} {p.price_monthly.toLocaleString("en-US")}</td>
                <td className="p-3 text-right">{p.price_yearly.toLocaleString("en-US")}</td>
                {LIMIT_FIELDS.map(([k]) => <td key={k} className="p-3 text-right">{(p[k as keyof Plan] as number | null) ?? "∞"}</td>)}
                <td className="p-3 text-xs">{p.features.length ? p.features.join(", ") : "core only"}</td>
                <td className="whitespace-nowrap p-3 text-right">
                  {canEdit && <>
                    <button className="text-brand underline" onClick={() => { setEdit(toDraft(p)); setErr(""); }}>Edit</button>
                    <button className="ms-3 text-muted underline" onClick={() => remove(p)}>Delete</button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
