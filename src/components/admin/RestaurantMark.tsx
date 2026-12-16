"use client";
import { setClientRestaurant } from "@/lib/restaurant-client";

/** Tells the browser-side staff screens which restaurant they're working in. Renders nothing. */
export default function RestaurantMark({ rid }: { rid: string }) {
  setClientRestaurant(rid);
  return null;
}
