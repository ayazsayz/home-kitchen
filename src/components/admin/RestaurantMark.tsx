"use client";
import { setClientBranch, setClientRestaurant } from "@/lib/restaurant-client";

/** Tells the browser-side staff screens which restaurant they're working in. Renders nothing. */
export default function RestaurantMark({ rid, branch }: { rid: string; branch: string | null }) {
  setClientRestaurant(rid);
  setClientBranch(branch);
  return null;
}
