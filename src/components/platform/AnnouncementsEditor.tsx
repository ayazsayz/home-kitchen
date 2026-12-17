"use client";
import { useState } from "react";
import type { AnnouncementRow } from "@/lib/announcements";
import type { Plan } from "@/lib/plans";
import { ROLES } from "@/lib/roles";

type Draft = {
  id?: string; title: string; body: string; level: "info" | "warning" | "success";
  plan_ids: string[]; restaurant_ids: string[]; roles: string[]; starts_at: string; ends_at: string; dismissible: boolean;
};
// <input type="datetime-local"> works in local time
const local = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const NEW = (): Draft => ({ title: "", body: "", level: "info", plan_ids: [], restaurant_ids: [], roles: ["owner", "manager"], starts_at: local(new Date().toISOString()), ends_at: "", dismissible: true });
const state = (a: AnnouncementRow) => {
  const now = Date.now();
  if (Date.parse(a.starts_at) > now) return "Scheduled";
  if (a.ends_at && Date.parse(a.ends_at) <= now) return "Ended";
  return "Live";
};

/** Portal → Announcements: messages shown on restaurants' staff screens. */
export default function AnnouncementsEditor({ initial, plans, restaurants, canEdit = true }: { initial: AnnouncementRow[]; plans: Plan[]; restaurants: { id: string; name: string }[]; canEdit?: boolean }) {
  const [list, setList] = useState(initial);
  const [e, setE] = useState<Draft | null>(null);
  const [err, setErr] = useState("");
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => e && setE({ ...e, [k]: v });
  const toggle = (k: "plan_ids" | "restaurant_ids" | "roles", v: string, on: boolean) => e && set(k, on ? [...e[k], v] : e[k].filter((x) => x !== v));

  const reload = async () => {
    const d = await fetch("/api/platform/announcements").then((r) => r.json()).catch(() => null);
    if (d?.announcements) setList(d.announcements);
  };
  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    if (!e) return;
    setErr("");
    const body = { ...e, starts_at: e.starts_at ? new Date(e.starts_at).toISOString() : null, ends_at: e.ends_at ? new Date(e.ends_at).toISOString() : null };
    const r = await fetch(e.id ? `/api/platform/announcements/${e.id}` : "/api/platform/announcements", { method: e.id ? "PUT" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setErr(d.error || "Could not save");
    setE(null);
    reload();
  }
  async function act(a: AnnouncementRow, what: "end" | "delete") {
    if (what === "delete" && !confirm(`Delete "${a.title}"?`)) return;
    await fetch(`/api/platform/announcements/${a.id}`, what === "end" ? { method: "PUT", headers: { "content-type": "application/json" }, body: '{"end":true}' } : { method: "DELETE" });
    reload();
  }
  const who = (a: AnnouncementRow) => [
    a.restaurant_ids.length ? a.restaurant_ids.map((id) => restaurants.find((r) => r.id === id)?.name ?? "?").join(", ") : "All restaurants",
    a.plan_ids.length ? `on ${a.plan_ids.map((id) => plans.find((p) => p.id === id)?.name ?? "?").join("/")}` : "",
    a.roles.length < ROLES.length ? `· ${a.roles.join(", ")}` : "· everyone",
  ].filter(Boolean).join(" ");

  return (
    <section className="space-y-4" data-testid="announcements-editor">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted">Shown at the top of the restaurant&apos;s staff screens until it ends or they dismiss it.</p>
        {canEdit && <button className="btn" onClick={() => { setE(NEW()); setErr(""); }}>+ New announcement</button>}
      </div>
      {e && (
        <form onSubmit={save} className="card grid gap-3 p-4 sm:grid-cols-2" data-testid="announcement-form">
          <label className="block sm:col-span-2"><span className="label">Title</span><input id="an-title" className="input" required maxLength={120} value={e.title} onChange={(x) => set("title", x.target.value)} /></label>
          <label className="block sm:col-span-2"><span className="label">Message</span><textarea id="an-body" className="input min-h-20" maxLength={1000} value={e.body} onChange={(x) => set("body", x.target.value)} /></label>
          <label className="block"><span className="label">Style</span>
            <select id="an-level" className="input" value={e.level} onChange={(x) => set("level", x.target.value as Draft["level"])}>
              <option value="info">📢 News</option><option value="warning">⚠️ Important</option><option value="success">🎉 Good news</option>
            </select>
          </label>
          <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={e.dismissible} onChange={(x) => set("dismissible", x.target.checked)} /> Staff can dismiss it</label>
          <label className="block"><span className="label">Starts</span><input id="an-start" type="datetime-local" className="input" value={e.starts_at} onChange={(x) => set("starts_at", x.target.value)} /></label>
          <label className="block"><span className="label">Ends (empty = until ended)</span><input id="an-end" type="datetime-local" className="input" value={e.ends_at} onChange={(x) => set("ends_at", x.target.value)} /></label>
          <fieldset><legend className="label">Who sees it</legend>
            <div className="flex flex-wrap gap-3 text-sm">
              {ROLES.map((r) => <label key={r.role} className="flex items-center gap-1"><input type="checkbox" data-role={r.role} checked={e.roles.includes(r.role)} onChange={(x) => toggle("roles", r.role, x.target.checked)} />{r.label}</label>)}
            </div>
          </fieldset>
          <fieldset><legend className="label">Plans (none ticked = all)</legend>
            <div className="flex flex-wrap gap-3 text-sm">
              {plans.map((p) => <label key={p.id} className="flex items-center gap-1"><input type="checkbox" data-plan={p.code} checked={e.plan_ids.includes(p.id)} onChange={(x) => toggle("plan_ids", p.id, x.target.checked)} />{p.name}</label>)}
            </div>
          </fieldset>
          <fieldset className="sm:col-span-2"><legend className="label">Restaurants (none ticked = all)</legend>
            <div className="flex max-h-32 flex-wrap gap-3 overflow-y-auto text-sm">
              {restaurants.map((r) => <label key={r.id} className="flex items-center gap-1"><input type="checkbox" data-restaurant={r.id} checked={e.restaurant_ids.includes(r.id)} onChange={(x) => toggle("restaurant_ids", r.id, x.target.checked)} />{r.name}</label>)}
            </div>
          </fieldset>
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2" role="alert">{err}</p>}
          <div className="flex gap-2 sm:col-span-2">
            <button className="btn">{e.id ? "Save" : "Publish"}</button>
            <button type="button" className="btn-ghost" onClick={() => setE(null)}>Cancel</button>
          </div>
        </form>
      )}
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr className="border-b border-line">
              <th className="p-3 font-medium">Announcement</th><th className="p-3 font-medium">For</th><th className="p-3 font-medium">Status</th>
              <th className="p-3 text-right font-medium" title="Staff who dismissed it">Seen by</th><th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id} className="border-b border-line last:border-0" data-testid="announcement-row">
                <td className="p-3"><b>{a.title}</b><div className="text-xs text-muted">{new Date(a.starts_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} · {a.created_by}</div></td>
                <td className="p-3 text-xs">{who(a)}</td>
                <td className="p-3">{state(a)}</td>
                <td className="p-3 text-right">{a.reads}</td>
                <td className="whitespace-nowrap p-3 text-right">
                  {canEdit && <>
                    <button className="text-brand underline" onClick={() => { setE({ ...a, starts_at: local(a.starts_at), ends_at: local(a.ends_at) }); setErr(""); }}>Edit</button>
                    {state(a) !== "Ended" && <button className="ms-3 text-muted underline" onClick={() => act(a, "end")}>End now</button>}
                    <button className="ms-3 text-muted underline" onClick={() => act(a, "delete")}>Delete</button>
                  </>}
                </td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={5} className="p-3 text-muted">No announcements yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
