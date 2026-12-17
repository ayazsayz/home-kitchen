"use client";
import { planLimitMessage } from "@/lib/plans";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase";
import { clientRestaurantId } from "@/lib/restaurant-client";
import type { TimeRange } from "@/lib/types";

type Hours = Partial<Record<string, TimeRange[]>>;
type Row = {
  id?: string; name: string; slug: string; address: string; phone: string; is_main: boolean; is_open: boolean; active: boolean;
  hours: Hours | null; sort: number; dirty?: boolean;
};
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "branch";

/** A branch's own weekly hours (one opening per day). */
function BranchHours({ value, onChange }: { value: Hours; onChange: (h: Hours) => void }) {
  return (
    <div className="grid gap-1.5 text-sm sm:grid-cols-2">
      {ORDER.map((d) => {
        const r = value[String(d)]?.[0];
        return (
          <div key={d} className="flex items-center gap-2">
            <label className="flex w-16 items-center gap-1.5">
              <input type="checkbox" className="h-4 w-4 accent-ok" checked={!!r} aria-label={`${DAYS[d]} open`}
                onChange={(e) => onChange({ ...value, [String(d)]: e.target.checked ? [{ open: "12:00", close: "23:00" }] : [] })} />
              {DAYS[d]}
            </label>
            {r ? (
              <>
                <input type="time" className="rounded-lg border border-line bg-paper px-2 py-1" value={r.open} aria-label={`${DAYS[d]} opens`}
                  onChange={(e) => onChange({ ...value, [String(d)]: [{ ...r, open: e.target.value }] })} />
                –
                <input type="time" className="rounded-lg border border-line bg-paper px-2 py-1" value={r.close} aria-label={`${DAYS[d]} closes`}
                  onChange={(e) => onChange({ ...value, [String(d)]: [{ ...r, close: e.target.value }] })} />
              </>
            ) : (
              <span className="text-muted">Closed</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Settings → Branches: the restaurant's outlets. Saves on its own (not with the main Save button). */
export default function BranchesSettings({ restaurantHours }: { restaurantHours: Hours | null }) {
  const db = useMemo(() => supabaseBrowser(), []);
  const [rows, setRows] = useState<Row[]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data } = await db.from("branches").select("*").eq("restaurant_id", clientRestaurantId())
      .order("is_main", { ascending: false }).order("sort").order("name");
    setRows((data ?? []) as Row[]);
  }, [db]);
  useEffect(() => {
    load();
  }, [load]);

  const set = (i: number, patch: Partial<Row>) => setRows((cur) => cur.map((r, k) => (k === i ? { ...r, ...patch, dirty: true } : r)));

  async function saveAll() {
    setBusy(true);
    setMsg("");
    for (const [i, r] of rows.entries()) {
      if (!r.dirty && r.id) continue;
      if (!r.name.trim()) {
        setBusy(false);
        return setMsg("Give every branch a name");
      }
      const payload = {
        name: r.name.trim(), slug: r.slug || slugify(r.name), address: r.address.trim(), phone: r.phone.trim(),
        is_open: r.is_open, active: r.is_main ? true : r.active, hours: r.hours, sort: i,
      };
      const { error } = r.id ? await db.from("branches").update(payload).eq("id", r.id) : await db.from("branches").insert(payload);
      if (error) {
        setBusy(false);
        return setMsg(error.code === "23505" ? `Two branches can't have the same short name (${payload.slug})` : planLimitMessage(error.message) ?? error.message);
      }
    }
    setBusy(false);
    setMsg("Saved");
    setTimeout(() => setMsg(""), 2500);
    load();
  }

  async function remove(i: number) {
    const r = rows[i];
    if (!r.id) return setRows((cur) => cur.filter((_, k) => k !== i));
    if (!confirm(`Delete branch "${r.name}"?`)) return;
    const { error } = await db.from("branches").delete().eq("id", r.id);
    if (error) return setMsg(`"${r.name}" already has orders, so it can't be deleted. Untick "Shown" to hide it instead.`);
    load();
  }

  return (
    <section className="space-y-3" data-testid="branches-settings">
      <p className="text-sm text-muted">
        With more than one branch, customers choose where they order from, and staff pick their branch at the top of the screen. Each branch can
        have its own prices and sold-out dishes (Menu), delivery areas (Delivery) and stock (Stock).
      </p>
      {rows.map((r, i) => (
        <div key={r.id ?? `new-${i}`} className="card space-y-3 p-4" data-testid="branch-row">
          <div className="flex flex-wrap items-center gap-2">
            <input className="input min-w-0 flex-1 font-semibold" placeholder="Branch name, e.g. Gulshan" value={r.name} aria-label={`Branch ${i + 1} name`}
              onChange={(e) => set(i, { name: e.target.value, ...(r.id ? {} : { slug: slugify(e.target.value) }) })} />
            {r.is_main && <span className="rounded-full bg-cream px-2 py-0.5 text-xs font-semibold">Main</span>}
            {!r.is_main && (
              <button type="button" className="px-1 text-red-600" onClick={() => remove(i)} aria-label={`Delete branch ${r.name}`}>✕</button>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input className="input" placeholder="Address" value={r.address} aria-label={`Branch ${i + 1} address`} onChange={(e) => set(i, { address: e.target.value })} />
            <input className="input" placeholder="Phone (blank = restaurant phone)" value={r.phone} aria-label={`Branch ${i + 1} phone`} onChange={(e) => set(i, { phone: e.target.value })} />
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-ok" checked={r.is_open} aria-label={`${r.name || "Branch"} taking orders`} onChange={(e) => set(i, { is_open: e.target.checked })} />
              Taking orders now
            </label>
            {!r.is_main && (
              <label className="flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4 accent-ok" checked={r.active} aria-label={`${r.name || "Branch"} shown`} onChange={(e) => set(i, { active: e.target.checked })} />
                Shown to customers and staff
              </label>
            )}
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-ok" checked={!!r.hours} aria-label={`${r.name || "Branch"} own hours`}
                onChange={(e) => set(i, { hours: e.target.checked ? (restaurantHours ?? {}) : null })} />
              Own opening hours (otherwise the restaurant&apos;s, in Hours)
            </label>
          </div>
          {r.hours && <BranchHours value={r.hours} onChange={(h) => set(i, { hours: h })} />}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-ghost"
          onClick={() => setRows([...rows, { name: "", slug: "", address: "", phone: "", is_main: false, is_open: true, active: true, hours: null, sort: rows.length }])}>
          + Add branch
        </button>
        <button type="button" className="btn" onClick={saveAll} disabled={busy}>{busy ? "Saving…" : "Save branches"}</button>
        {msg && <span className={`text-sm ${msg === "Saved" ? "text-ok" : "text-red-700"}`} role="status">{msg}</span>}
      </div>
    </section>
  );
}
