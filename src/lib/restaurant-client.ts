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
