import "server-only";
import { supabaseAdmin } from "./supabase-server";
import type { PlatformAdmin } from "./platform";
import { requestBase, separatePortal } from "./platform-host";

/** Support logins: a platform admin works inside a restaurant as its owner for a limited time. All logged. */

export const SUPPORT_MINUTES = 60;

/** Adds an entry to the portal's audit log (never fails the request). */
export async function audit(admin: PlatformAdmin | { userId: string | null; email: string }, action: string, restaurantId: string | null, details: Record<string, unknown> = {}) {
  const { error } = await supabaseAdmin().from("platform_audit").insert({ admin_id: admin.userId, admin_email: admin.email, action, restaurant_id: restaurantId, details });
  if (error) console.error("audit", error);
}

export async function startSupport(admin: PlatformAdmin, restaurantId: string, reason: string): Promise<{ until: string } | { error: string }> {
  const db = supabaseAdmin();
  const { data: r } = await db.from("restaurants").select("id, name").eq("id", restaurantId).maybeSingle();
  if (!r) return { error: "Restaurant not found" };
  const { data: mine } = await db.from("staff").select("restaurant_id, support_until").eq("user_id", admin.userId).maybeSingle();
  if (mine && !mine.support_until) return { error: "This login is also a restaurant's staff member. Use a separate login for the platform." };
  if (mine) await endSupport(admin, "switched");
  const until = new Date(Date.now() + SUPPORT_MINUTES * 60000).toISOString();
  const { error } = await db.from("staff").insert({
    user_id: admin.userId, restaurant_id: restaurantId, role: "owner", active: true,
    name: `Support · ${admin.email}`, email: admin.email, support_until: until, support_reason: reason,
  });
  if (error) return { error: "Could not start the support login" };
  await audit(admin, "support_start", restaurantId, { reason, until, restaurant: r.name });
  return { until };
}

/** Ends the admin's support login (if any). how: ended | expired | switched | removed. */
export async function endSupport(admin: { userId: string; email: string }, how = "ended") {
  const db = supabaseAdmin();
  const { data: row } = await db.from("staff").select("restaurant_id, support_until").eq("user_id", admin.userId).not("support_until", "is", null).maybeSingle();
  if (!row) return false;
  await db.from("staff").delete().eq("user_id", admin.userId).not("support_until", "is", null);
  await audit(admin, how === "expired" ? "support_expired" : how === "removed" ? "support_removed" : "support_end", row.restaurant_id, { how });
  return true;
}

/** Removes the admin's support login once its time is up. */
export async function endIfExpired(admin: { userId: string; email: string }) {
  const { data: row } = await supabaseAdmin().from("staff").select("support_until").eq("user_id", admin.userId).not("support_until", "is", null).maybeSingle();
  if (row && Date.parse(row.support_until) <= Date.now()) return endSupport(admin, "expired");
  return false;
}

export type AuditRow = { id: number; admin_email: string; action: string; restaurant_id: string | null; details: Record<string, unknown>; created_at: string };

export async function listAudit(restaurantId?: string, limit = 200): Promise<AuditRow[]> {
  let q = supabaseAdmin().from("platform_audit").select("id, admin_email, action, restaurant_id, details, created_at").order("created_at", { ascending: false }).limit(limit);
  if (restaurantId) q = q.eq("restaurant_id", restaurantId);
  const { data } = await q;
  return (data ?? []) as AuditRow[];
}

// ============================================================== hand-off to the restaurant's address (PLATFORM_HOST)
/**
 * The restaurant's own web address, with this request's protocol (and port, for local setups):
 * its custom domain, DEFAULT_RESTAURANT_URL for the original install, its sub-domain, or this address.
 */
export async function restaurantOrigin(rid: string, headers: Headers, url: string) {
  const b = requestBase(headers, url);
  const port = b.port ? `:${b.port}` : "";
  const db = supabaseAdmin();
  const { data: dom } = await db.from("restaurant_domains").select("domain").eq("restaurant_id", rid).limit(1).maybeSingle();
  if (dom?.domain) return `${b.proto}://${dom.domain}${port}`;
  const { data: r } = await db.from("restaurants").select("slug, is_default").eq("id", rid).maybeSingle();
  if (r?.is_default && process.env.DEFAULT_RESTAURANT_URL) return process.env.DEFAULT_RESTAURANT_URL.replace(/\/+$/, "");
  const d = (process.env.PLATFORM_DOMAIN || "").split(",")[0]?.trim();
  if (r && d) return `${b.proto}://${r.slug.toLowerCase()}.${d}${port}`;
  return `${b.proto}://${b.host}`;
}

/**
 * Where to send a platform admin to work in the restaurant. On a one-address install it's /admin on this address
 * (same session). With a separate portal (PLATFORM_HOST or a platform-only app), a one-time sign-in link for the restaurant's address, because the platform session
 * belongs to the platform address only.
 */
export async function supportEntryUrl(admin: PlatformAdmin, rid: string, headers: Headers, url: string): Promise<string> {
  if (!separatePortal()) return "/admin";
  const { data, error } = await supabaseAdmin().auth.admin.generateLink({ type: "magiclink", email: admin.email });
  const token = data?.properties?.hashed_token;
  if (error || !token) throw new Error("Could not make the sign-in link");
  return `${await restaurantOrigin(rid, headers, url)}/api/support/enter?t=${encodeURIComponent(token)}`;
}
