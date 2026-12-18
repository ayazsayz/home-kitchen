"use client";
import { useState } from "react";
import type { TeamMember } from "@/lib/platform-team";
import { PLATFORM_ROLES } from "@/lib/platform-roles";

const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.max(1, m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const json = { "content-type": "application/json" };
const newPassword = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");

/** Portal → Team (super admins): who runs the platform, their role, on/off, new password. */
export default function TeamTab({ initial, meId }: { initial: TeamMember[]; meId: string }) {
  const [team, setTeam] = useState(initial);
  const [f, setF] = useState<{ email: string; name: string; role: string; password: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = async () => {
    const x = await fetch("/api/platform/team").then((r) => r.json()).catch(() => null);
    if (x?.team) setTeam(x.team);
  };
  const patch = async (m: TeamMember, body: object, done?: string) => {
    setMsg(null);
    const r = await fetch(`/api/platform/team/${m.user_id}`, { method: "PATCH", headers: json, body: JSON.stringify(body) });
    const x = await r.json().catch(() => ({}));
    setMsg(r.ok ? (done ? { ok: true, text: done } : null) : { ok: false, text: x.error || "Could not save" });
    reload();
  };

  return (
    <section className="space-y-4" data-testid="team-tab">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted">Platform users sign in on the portal&apos;s own address. They can&apos;t also be restaurant staff.</p>
        <button className="btn" onClick={() => { setF({ email: "", name: "", role: "support", password: newPassword() }); setMsg(null); }}>+ Add person</button>
      </div>
      {msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-700"}`} role={msg.ok ? "status" : "alert"} data-testid="team-msg">{msg.text}</p>}
      {f && (
        <form className="card grid gap-3 p-4 sm:grid-cols-4" data-testid="team-form" onSubmit={async (e) => {
          e.preventDefault();
          setMsg(null);
          const r = await fetch("/api/platform/team", { method: "POST", headers: json, body: JSON.stringify(f) });
          const x = await r.json().catch(() => ({}));
          if (!r.ok) return setMsg({ ok: false, text: x.error || "Could not add" });
          setMsg({ ok: true, text: `Added ${f.email}. Send them the sign-in address and this password: ${f.password} (if they're new — they can change it later).` });
          setF(null);
          reload();
        }}>
          <label className="block"><span className="label">Email</span><input id="tm-email" type="email" required className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          <label className="block"><span className="label">Name</span><input id="tm-name" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="block"><span className="label">Role</span>
            <select id="tm-role" className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
              {PLATFORM_ROLES.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}
            </select>
          </label>
          <label className="block"><span className="label">Password (new logins)</span><input id="tm-password" className="input font-mono" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
          <p className="text-xs text-muted sm:col-span-4">{PLATFORM_ROLES.find((r) => r.role === f.role)?.note}. If the email already has a login, it keeps its own password.</p>
          <div className="flex gap-2 sm:col-span-4"><button className="btn">Add to team</button><button type="button" className="btn-ghost" onClick={() => setF(null)}>Cancel</button></div>
        </form>
      )}
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr className="border-b border-line"><th className="p-3 font-medium">Person</th><th className="p-3 font-medium">Role</th><th className="p-3 font-medium">Status</th><th className="p-3 font-medium">Two-step</th><th className="p-3 font-medium">Last seen</th><th className="p-3" /></tr>
          </thead>
          <tbody>
            {team.map((m) => (
              <tr key={m.user_id} className={`border-b border-line last:border-0 ${m.active ? "" : "text-muted"}`} data-testid="team-row">
                <td className="p-3"><b>{m.name || m.email}</b>{m.name && <div className="text-xs text-muted">{m.email}</div>}{m.user_id === meId && <span className="ms-1 text-xs text-brand-dark">(you)</span>}</td>
                <td className="p-3">
                  <select aria-label={`Role of ${m.email}`} className="input !min-h-0 !w-auto !py-1 text-xs" value={m.role} disabled={m.user_id === meId} onChange={(e) => patch(m, { role: e.target.value })}>
                    {PLATFORM_ROLES.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}
                  </select>
                </td>
                <td className="p-3">{m.active ? "Active" : "Switched off"}</td>
                <td className="p-3" data-testid="mfa-cell">{m.mfa ? "✅ On" : <span className="text-amber-700">Off</span>}</td>
                <td className="p-3 text-xs">{ago(m.last_seen_at)}</td>
                <td className="whitespace-nowrap p-3 text-right">
                  {m.user_id !== meId && (
                    <button className="text-muted underline" onClick={() => patch(m, { active: !m.active })}>{m.active ? "Switch off" : "Switch on"}</button>
                  )}
                  {m.mfa && m.user_id !== meId && <button className="ms-3 text-muted underline" onClick={() => confirm(`Reset two-step sign-in for ${m.email}? They'll set it up again at their next sign-in.`) && patch(m, { reset_mfa: true }, `Two-step sign-in reset for ${m.email}`)}>Reset two-step</button>}
                  <button className="ms-3 text-brand underline" onClick={() => {
                    const p = newPassword();
                    if (confirm(`Set a new password for ${m.email}?`)) patch(m, { password: p }, `New password for ${m.email}: ${p}`);
                  }}>New password</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-0.5 text-xs text-muted">{PLATFORM_ROLES.map((r) => <li key={r.role}><b>{r.label}:</b> {r.note}</li>)}</ul>
    </section>
  );
}
