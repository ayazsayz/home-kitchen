"use client";
import { useState } from "react";

/** Shown while a platform admin is logged in to this restaurant for support. */
export default function SupportBar({ until }: { until: string }) {
  const [busy, setBusy] = useState(false);
  const time = new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  async function end() {
    setBusy(true);
    const r = await fetch("/api/admin/support/end", { method: "POST" }).then((x) => x.json()).catch(() => ({}));
    window.location.href = r.url || "/platform";
  }
  return (
    <div className="no-print flex flex-wrap items-center justify-center gap-3 bg-sky-700 px-4 py-2 text-sm text-white" data-testid="support-bar">
      <span suppressHydrationWarning>🛟 Support login — you&apos;re working as this restaurant&apos;s owner until {time}. It&apos;s in the audit log.</span>
      <button onClick={end} disabled={busy} className="rounded-lg bg-white/20 px-3 py-1 font-semibold hover:bg-white/30">{busy ? "Ending…" : "End support login"}</button>
    </div>
  );
}
