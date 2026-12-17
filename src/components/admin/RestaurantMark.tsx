"use client";
import { setClientBranch, setClientFeatures, setClientRestaurant } from "@/lib/restaurant-client";

/** Tells the browser-side staff screens which restaurant they're working in. Renders nothing. */
export default function RestaurantMark({ rid, branch, features = null }: { rid: string; branch: string | null; features?: string[] | null }) {
  setClientRestaurant(rid);
  setClientBranch(branch);
  setClientFeatures(features);
  return null;
}
