import { audit } from "@/lib/support";
import { planLimitMessage } from "@/lib/plans";
import { NextResponse } from "next/server";
import { requestDb } from "@/lib/tenant";
import { currentStaff } from "@/lib/require-staff";
import { isRole } from "@/lib/roles";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

async function ownerOnly() {
  const me = await currentStaff();
  return me?.role === "owner" ? me : null;
}

async function activeOwners(exceptUserId?: string) {
  let q = (await requestDb()).from("staff").select("user_id", { count: "exact", head: true }).eq("role", "owner").eq("active", true).is("support_until", null);
  if (exceptUserId) q = q.neq("user_id", exceptUserId);
  const { count } = await q;
  return count ?? 0;
}

/** Add a staff login: { name, email, password, role }. Owner only. */
export async function POST(req: Request) {
  if (!(await ownerOnly())) return bad("Only the owner can add staff", 403);
  const b = await req.json().catch(() => ({}));
  const name = String(b.name ?? "").trim().slice(0, 60);
  const email = String(b.email ?? "").trim().toLowerCase();
  const password = String(b.password ?? "");
  if (!name) return bad("Enter a name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("Enter a valid email (it's their login)");
  if (password.length < 8) return bad("Password must be at least 8 characters");
  if (!isRole(b.role)) return bad("Choose a role");

  const db = await requestDb();
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } });
  if (error || !data.user) {
    return bad(/already|exists|registered/i.test(error?.message ?? "") ? "That email already has a login" : error?.message || "Could not create login");
  }
  const { error: sErr } = await db.from("staff").insert({ user_id: data.user.id, name, email, role: b.role });
  if (sErr) {
    await db.auth.admin.deleteUser(data.user.id).catch(() => {});
    const limit = planLimitMessage(sErr.message);
    if (sErr.message.includes("PLATFORM_USER")) return bad("This email belongs to a platform user and can't be restaurant staff", 409);
    return limit ? bad(limit, 403) : bad("Could not save staff member", 500);
  }
  return NextResponse.json({ ok: true, user_id: data.user.id });
}

/** Change a staff member: { user_id, role?, active?, name?, password?, branch_ids? }. Owner only. */
export async function PATCH(req: Request) {
  const me = await ownerOnly();
  if (!me) return bad("Only the owner can change staff", 403);
  const b = await req.json().catch(() => ({}));
  const userId = String(b.user_id ?? "");
  const db = await requestDb();
  const { data: target } = await db.from("staff").select("*").eq("user_id", userId).maybeSingle();
  if (!target) return bad("Staff member not found", 404);
  if (target.support_until) {
    // a platform support login: the owner can only remove it
    if (b.active !== false) return bad("A support login can't be changed — remove it instead");
    await audit({ userId: target.user_id, email: target.email }, "support_removed", target.restaurant_id, { removed_by: me.email });
    await (await requestDb()).from("staff").delete().eq("user_id", userId);
    return NextResponse.json({ ok: true });
  }

  const patch: Record<string, unknown> = {};
  if (b.name !== undefined) patch.name = String(b.name).trim().slice(0, 60);
  if (b.role !== undefined) {
    if (!isRole(b.role)) return bad("Unknown role");
    patch.role = b.role;
  }
  if (b.active !== undefined) patch.active = Boolean(b.active);
  if (b.branch_ids !== undefined) {
    // null / [] = every branch; otherwise only this restaurant's branches
    const want = Array.isArray(b.branch_ids) ? [...new Set(b.branch_ids.map(String))] : [];
    if (want.length) {
      const { data: own } = await db.from("branches").select("id").in("id", want);
      if ((own ?? []).length !== want.length) return bad("Unknown branch");
    }
    patch.branch_ids = want.length ? want : null;
  }

  // Never leave the shop without an active owner.
  const losesOwner = target.role === "owner" && target.active && (patch.role && patch.role !== "owner" || patch.active === false);
  if (losesOwner && (await activeOwners(userId)) === 0) return bad("There must be at least one active owner");

  if (b.password !== undefined) {
    const pw = String(b.password);
    if (pw.length < 8) return bad("Password must be at least 8 characters");
    const { error } = await db.auth.admin.updateUserById(userId, { password: pw });
    if (error) return bad(error.message);
  }
  if (Object.keys(patch).length) {
    const { error } = await db.from("staff").update(patch).eq("user_id", userId);
    if (error) return bad(planLimitMessage(error.message) ?? error.message, planLimitMessage(error.message) ? 403 : 500);
  }
  return NextResponse.json({ ok: true });
}
