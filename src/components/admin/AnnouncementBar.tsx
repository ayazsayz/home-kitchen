"use client";
import { useState } from "react";

type A = { id: string; title: string; body: string; level: "info" | "warning" | "success"; dismissible: boolean };
const STYLE = { info: "bg-sky-50 text-sky-900 border-sky-200", warning: "bg-amber-50 text-amber-900 border-amber-200", success: "bg-emerald-50 text-emerald-900 border-emerald-200" };
const ICON = { info: "📢", warning: "⚠️", success: "🎉" };

/** Messages from the platform (Portal → Announcements) on the staff screens. */
export default function AnnouncementBar({ items }: { items: A[] }) {
  const [list, setList] = useState(items);
  if (!list.length) return null;
  async function dismiss(id: string) {
    setList((l) => l.filter((x) => x.id !== id));
    await fetch("/api/admin/announcements", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => {});
  }
  return (
    <div className="no-print mx-auto max-w-6xl space-y-2 px-4 pt-4" data-testid="announcements">
      {list.map((a) => (
        <div key={a.id} className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${STYLE[a.level]}`} data-testid="announcement">
          <span aria-hidden>{ICON[a.level]}</span>
          <div className="flex-1">
            <div className="font-semibold">{a.title}</div>
            {a.body && <div className="mt-0.5 whitespace-pre-line">{a.body}</div>}
          </div>
          {a.dismissible && <button className="text-lg leading-none opacity-60 hover:opacity-100" aria-label={`Dismiss ${a.title}`} onClick={() => dismiss(a.id)}>×</button>}
        </div>
      ))}
    </div>
  );
}
