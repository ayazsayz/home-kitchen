import "server-only";
import { supabaseAdmin } from "./supabase-server";
import { isRole, type Role } from "./roles";
import type { StaffMember } from "./require-staff";

/** Messages from the platform to restaurants' staff (migration 025). */

export const LEVELS = ["info", "warning", "success"] as const;
export type Level = (typeof LEVELS)[number];

export type Announcement = {
  id: string; title: string; body: string; level: Level;
  plan_ids: string[]; restaurant_ids: string[]; roles: Role[];
  starts_at: string; ends_at: string | null; dismissible: boolean; created_by: string; created_at: string;
};
export type AnnouncementRow = Announcement & { reads: number };

/** Live announcements this staff member hasn't dismissed. */
export async function announcementsFor(me: StaffMember): Promise<Pick<Announcement, "id" | "title" | "body" | "level" | "dismissible">[]> {
  const db = supabaseAdmin();
  const now = new Date().toISOString();
  const [{ data: list }, { data: r }, { data: read }] = await Promise.all([
    db.from("announcements").select("*").lte("starts_at", now).or(`ends_at.is.null,ends_at.gt.${now}`).order("starts_at", { ascending: false }).limit(20),
    db.from("restaurants").select("plan_id").eq("id", me.restaurantId).maybeSingle(),
    db.from("announcement_reads").select("announcement_id").eq("user_id", me.userId),
  ]);
  const done = new Set((read ?? []).map((x) => x.announcement_id));
  return ((list ?? []) as Announcement[])
    .filter((a) => !a.restaurant_ids.length || a.restaurant_ids.includes(me.restaurantId))
    .filter((a) => !a.plan_ids.length || (!!r?.plan_id && a.plan_ids.includes(r.plan_id)))
    .filter((a) => !a.roles.length || a.roles.includes(me.role))
    .filter((a) => !(a.dismissible && done.has(a.id)))
    .map(({ id, title, body, level, dismissible }) => ({ id, title, body, level, dismissible }));
}

export async function listAnnouncements(): Promise<AnnouncementRow[]> {
  const db = supabaseAdmin();
  const [{ data }, { data: reads }] = await Promise.all([
    db.from("announcements").select("*").order("starts_at", { ascending: false }).limit(200),
    db.from("announcement_reads").select("announcement_id").limit(100000),
  ]);
  const count = new Map<string, number>();
  for (const x of reads ?? []) count.set(x.announcement_id, (count.get(x.announcement_id) ?? 0) + 1);
  return ((data ?? []) as Announcement[]).map((a) => ({ ...a, reads: count.get(a.id) ?? 0 }));
}

const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))] : []);
const when = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const d = new Date(String(v));
  return isNaN(d.getTime()) ? undefined : d.toISOString();
};

/** Checks and tidies an announcement from the portal form. */
export function cleanAnnouncement(b: Record<string, unknown>) {
  const title = String(b.title ?? "").trim().slice(0, 120);
  if (!title) return "Enter a title";
  const level = String(b.level ?? "info");
  if (!LEVELS.includes(level as Level)) return "Unknown style";
  const roles = Array.isArray(b.roles) ? [...new Set(b.roles.filter(isRole))] : ["owner", "manager"];
  if (!roles.length) return "Choose who sees it";
  const starts = when(b.starts_at);
  const ends = when(b.ends_at);
  if (starts === undefined || ends === undefined) return "Dates: not a date";
  if (starts && ends && ends <= starts) return "It must end after it starts";
  return {
    title, body: String(b.body ?? "").trim().slice(0, 1000), level: level as Level,
    plan_ids: ids(b.plan_ids), restaurant_ids: ids(b.restaurant_ids), roles,
    starts_at: starts ?? new Date().toISOString(), ends_at: ends, dismissible: b.dismissible !== false,
  };
}
