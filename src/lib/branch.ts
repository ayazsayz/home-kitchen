import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { requestDb } from "./tenant";
import { currentStaff, type StaffMember } from "./require-staff";
import { AREA_HEADER } from "./tenant-resolve";
import type { Settings } from "./types";

/** A restaurant's outlet. */
export type Branch = {
  id: string; name: string; slug: string; address: string; phone: string; is_main: boolean; is_open: boolean;
  hours: Settings["hours"] | null; active: boolean; sort: number; map_lat: number | null; map_lng: number | null;
};
export type BranchOverride = { menu_item_id: string; price: number | null; price_foodpanda: number | null; available: boolean | null };

/** Cookies remembering the chosen branch: customers' and staff's are separate. */
export const CUSTOMER_BRANCH_COOKIE = "hk_branch";
export const STAFF_BRANCH_COOKIE = "hk_staff_branch";
/** Staff cookie value meaning "every branch" (owners and unrestricted managers). */
export const ALL_BRANCHES = "all";

/** The restaurant's branches (active ones only unless asked), main first. Once per request. */
export const branches = cache(async (withInactive = false): Promise<Branch[]> => {
  const db = await requestDb();
  let q = db.from("branches").select("*");
  if (!withInactive) q = q.eq("active", true);
  const { data } = await q.order("is_main", { ascending: false }).order("sort").order("name");
  return (data ?? []) as Branch[];
});

const main = (list: Branch[]) => list.find((b) => b.is_main) ?? list[0] ?? null;

/** The branch a customer is ordering from: the one they picked (cookie), else the main branch. */
export const customerBranch = cache(async (): Promise<Branch | null> => {
  const list = await branches();
  const picked = (await cookies()).get(CUSTOMER_BRANCH_COOKIE)?.value;
  return list.find((b) => b.id === picked) ?? main(list);
});

/** Branches this staff member may work at (no branch list = all of them). */
export function allowedBranches(staff: Pick<StaffMember, "branchIds">, list: Branch[]) {
  return staff.branchIds?.length ? list.filter((b) => staff.branchIds!.includes(b.id)) : list;
}

/**
 * The branch a staff member is working in: the one chosen in the menu bar (cookie), limited to their branches.
 * null = every branch (only for staff who aren't limited to some branches).
 */
export async function staffBranch(staff: StaffMember): Promise<{ branch: Branch | null; allowed: Branch[]; canSeeAll: boolean }> {
  const allowed = allowedBranches(staff, await branches());
  const canSeeAll = !staff.branchIds?.length;
  const picked = (await cookies()).get(STAFF_BRANCH_COOKIE)?.value;
  const chosen = allowed.find((b) => b.id === picked);
  if (chosen) return { branch: chosen, allowed, canSeeAll };
  if (canSeeAll) return { branch: picked === ALL_BRANCHES || allowed.length > 1 ? null : main(allowed), allowed, canSeeAll };
  return { branch: allowed[0] ?? null, allowed, canSeeAll };
}

/**
 * The branch this request works with (prices, opening, delivery areas):
 * staff pages → the staff member's branch ("every branch" counts as the main branch); otherwise the customer's.
 */
export const requestBranch = cache(async (): Promise<Branch | null> => {
  let staffArea = false;
  try {
    staffArea = (await headers()).get(AREA_HEADER) === "staff";
  } catch {
    /* outside a request */
  }
  if (staffArea) {
    const me = await currentStaff();
    if (me) {
      const { branch, allowed } = await staffBranch(me);
      return branch ?? main(allowed) ?? main(await branches());
    }
  }
  return customerBranch();
});

/** Restaurant settings as they apply at this branch: its opening switch, hours, phone and address. */
export function settingsAtBranch<T extends Settings>(s: T, b: Branch | null): T {
  if (!b) return s;
  return {
    ...s,
    is_open: s.is_open && b.is_open,
    hours: b.hours ?? s.hours,
    phone: b.phone || s.phone,
    address: b.address || s.address,
    map_center_lat: b.map_lat ?? s.map_center_lat,
    map_center_lng: b.map_lng ?? s.map_center_lng,
  };
}

/** A branch's own prices / sold-out marks. */
export async function branchOverrides(branchId: string | null | undefined): Promise<Map<string, BranchOverride>> {
  if (!branchId) return new Map();
  const db = await requestDb();
  const { data } = await db.from("branch_menu").select("menu_item_id, price, price_foodpanda, available").eq("branch_id", branchId);
  return new Map((data ?? []).map((o) => [o.menu_item_id, { ...o, price: o.price == null ? null : Number(o.price), price_foodpanda: o.price_foodpanda == null ? null : Number(o.price_foodpanda) }]));
}

/** Apply a branch's prices and sold-out marks to menu rows. */
export function atBranch<T extends { id: string; price: number | string; available?: boolean; price_foodpanda?: number | string | null }>(rows: T[], ov: Map<string, BranchOverride>): T[] {
  if (!ov.size) return rows;
  return rows.map((r) => {
    const o = ov.get(r.id);
    if (!o) return r;
    return {
      ...r,
      ...(o.price != null ? { price: o.price } : {}),
      ...(o.price_foodpanda != null ? { price_foodpanda: o.price_foodpanda } : {}),
      ...(o.available != null ? { available: o.available } : {}),
    };
  });
}
