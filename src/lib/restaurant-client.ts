"use client";
/**
 * The signed-in staff member's restaurant, for staff screens running in the browser.
 * Set once by <RestaurantMark> in the admin layout (before any page code runs its effects).
 */
let rid = "";
export function setClientRestaurant(v: string) {
  rid = v;
}
export function clientRestaurantId() {
  return rid;
}

let branch: string | null = null;
/** The branch chosen in the menu bar; null = every branch. */
export function setClientBranch(v: string | null) {
  branch = v;
}
export function clientBranchId() {
  return branch;
}

let features: string[] | null = null;
/** The plan's features (null = everything). */
export function setClientFeatures(v: string[] | null) {
  features = v;
}
export function clientHas(f: string) {
  return !features || features.includes(f);
}
