import "server-only";
import { supabaseAdmin } from "./supabase-server";
import { audit, endSupport } from "./support";
import { isPlatformRole, type PlatformRole } from "./platform-roles";
import type { PlatformAdmin } from "./platform";
import { resetMfa } from "./platform-mfa";

/** Portal → Team: the people who run the platform (migration 029). Super admins only. */

export type TeamMember = { user_id: string; email: string; name: string; role: PlatformRole; active: boolean; invited_by: string; created_at: string; last_seen_at: string | null; mfa: boolean };

export async function listTeam(): Promise<TeamMember[]> {
  const db = supabaseAdmin();
  const [{ data }, { data: mfa }] = await Promise.all([
    db.from("platform_admins").select("user_id, email, name, role, active, invited_by, created_at, last_seen_at").order("created_at"),
    db.from("platform_mfa").select("user_id").not("enabled_at", "is", null),
  ]);
  const on = new Set((mfa ?? []).map((m) => m.user_id));
  return ((data ?? []) as Omit<TeamMember, "mfa">[]).map((m) => ({ ...m, mfa: on.has(m.user_id) }));
}

const activeSupers = async (except?: string) => {
  let q = supabaseAdmin().from("platform_admins").select("user_id", { count: "exact", head: true }).eq("role", "super_admin").eq("active", true);
  if (except) q = q.neq("user_id", except);
  return (await q).count ?? 0;
};

/** Adds someone to the team. New logins need a password (8+ characters); an existing login keeps its own. */
export async function invite(by: PlatformAdmin, x: { email: string; name: string; role: string; password?: string }): Promise<string | null> {
  const email = x.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return "Enter a valid email";
  if (!isPlatformRole(x.role)) return "Choose a role";
  const db = supabaseAdmin();
  let userId: string | null = null;
  let created = false;
  if (x.password) {
    if (x.password.length < 8) return "Password: at least 8 characters";
    const { data, error } = await db.auth.admin.createUser({ email, password: x.password, email_confirm: true });
    if (data?.user) { userId = data.user.id; created = true; }
    else if (!/already|exists|registered/i.test(error?.message ?? "")) return "Could not create the login";
  }
  if (!userId) {
    // an existing login: find it (generateLink returns the user without sending anything)
    const { data } = await db.auth.admin.generateLink({ type: "magiclink", email });
    userId = data?.user?.id ?? null;
    if (!userId) return "No login with this email yet — give a password to create one";
  }
  const { error } = await db.from("platform_admins").insert({ user_id: userId, email, name: x.name.trim().slice(0, 60), role: x.role, invited_by: by.email });
  if (error) {
    if (created) await db.auth.admin.deleteUser(userId).catch(() => {});
    if (error.code === "23505") return "Already on the team";
    if (error.message.includes("RESTAURANT_STAFF")) return "This email is a restaurant staff login. Platform users must use a separate email.";
    return "Could not add them";
  }
  await audit(by, "team_invite", null, { email, role: x.role, new_login: created });
  return null;
}

/** Change someone's role, name, on/off, or set a new password. You can't change your own role or switch yourself off,
 *  and there's always at least one active super admin. */
export async function updateMember(by: PlatformAdmin, userId: string, b: { role?: string; active?: boolean; name?: string; password?: string; resetMfa?: boolean }): Promise<string | null> {
  const db = supabaseAdmin();
  const { data: m } = await db.from("platform_admins").select("email, role, active, name").eq("user_id", userId).maybeSingle();
  if (!m) return "Not on the team";
  const patch: Record<string, unknown> = {};
  if (b.role !== undefined && b.role !== m.role) {
    if (!isPlatformRole(b.role)) return "Choose a role";
    if (userId === by.userId) return "You can't change your own role";
    if (m.role === "super_admin" && m.active && (await activeSupers(userId)) === 0) return "Keep at least one active super admin";
    patch.role = b.role;
  }
  if (b.active !== undefined && b.active !== m.active) {
    if (userId === by.userId) return "You can't switch yourself off";
    if (!b.active && m.role === "super_admin" && (await activeSupers(userId)) === 0) return "Keep at least one active super admin";
    patch.active = !!b.active;
  }
  if (b.name !== undefined) patch.name = String(b.name).trim().slice(0, 60);
  if (b.password) {
    if (b.password.length < 8) return "Password: at least 8 characters";
    const { error } = await db.auth.admin.updateUserById(userId, { password: b.password });
    if (error) return "Could not set the password";
  }
  if (b.resetMfa) {
    if (userId === by.userId) return "Reset your own two-step sign-in by setting it up again";
    await resetMfa(userId);
  }
  if (Object.keys(patch).length) {
    const { error } = await db.from("platform_admins").update(patch).eq("user_id", userId);
    if (error) return "Could not save";
  }
  if (patch.active === false) await endSupport({ userId, email: m.email }, "removed"); // switched off: no support login left behind
  const changes = Object.fromEntries(Object.keys(patch).map((k) => [k, { from: (m as Record<string, unknown>)[k], to: patch[k] }]));
  if (Object.keys(changes).length || b.password || b.resetMfa) await audit(by, "team_update", null, { email: m.email, ...changes, ...(b.password ? { password: "changed" } : {}), ...(b.resetMfa ? { two_step: "reset" } : {}) });
  return null;
}
