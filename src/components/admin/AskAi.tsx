"use client";
import { Fragment, useEffect, useRef, useState } from "react";

type Turn = { q: string; a: string; used?: string[] };

const SUGGESTIONS = [
  "How did sales go last week compared to the week before?",
  "Which dishes make the most profit, and which the least?",
  "What are my busiest days and hours?",
  "Which ingredients are running low?",
  "What do customers complain about in reviews?",
  "Pichle mahine sab se zyada kya bika?",
];

/** Tiny Markdown: **bold**, bullet lists, | tables |, paragraphs. */
function Md({ text }: { text: string }) {
  const bold = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") && p.endsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : <Fragment key={i}>{p}</Fragment>));
  const blocks = text.replace(/\r/g, "").split(/\n{2,}/);
  return (
    <div className="space-y-2">
      {blocks.map((b, i) => {
        const lines = b.split("\n").filter((l) => l.trim());
        if (lines.length > 1 && lines.every((l) => l.trim().startsWith("|"))) {
          const rows = lines.filter((l) => !/^\s*\|?\s*:?-{2,}/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
          return (
            <div key={i} className="overflow-x-auto"><table className="w-full text-sm"><tbody>
              {rows.map((r, j) => <tr key={j} className={j === 0 ? "font-semibold" : "border-t border-line"}>{r.map((c, k) => <td key={k} className="px-2 py-1">{bold(c)}</td>)}</tr>)}
            </tbody></table></div>
          );
        }
        if (lines.every((l) => /^\s*([-*•]|\d+\.)\s/.test(l))) return <ul key={i} className="list-disc space-y-0.5 ps-5">{lines.map((l, j) => <li key={j}>{bold(l.replace(/^\s*([-*•]|\d+\.)\s/, ""))}</li>)}</ul>;
        return <p key={i}>{lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{bold(l.replace(/^#+\s*/, ""))}</Fragment>)}</p>;
      })}
    </div>
  );
}

/** Ask your business: questions in plain words, answered from the restaurant's own numbers. */
export default function AskAi({ configured }: { configured: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns, busy]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setErr("");
    setQ("");
    const r = await fetch("/api/admin/ai/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: text, history: turns.slice(-6).map(({ q, a }) => ({ q, a })) }) }).catch(() => null);
    const x = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r || !r.ok) {
      setQ(text);
      return setErr(x.error || "No internet — try again");
    }
    setTurns((t) => [...t, { q: text, a: x.answer, used: x.used }]);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4" data-testid="ask-ai">
      <div>
        <h1 className="text-2xl font-bold">✨ Ask AI</h1>
        <p className="text-sm text-muted">Ask about your sales, dishes, costs, stock, customers and reviews — in English or Urdu. Answers come from your own numbers.</p>
      </div>
      {!configured && <p className="rounded-xl bg-amber-50 px-4 py-3 text-amber-900">AI isn&apos;t set up on this platform yet.</p>}
      {turns.length === 0 && (
        <div className="flex flex-wrap gap-2" data-testid="ask-suggestions">
          {SUGGESTIONS.map((s) => <button key={s} type="button" className="rounded-full border border-line bg-paper px-3 py-1.5 text-sm hover:border-brand" disabled={!configured || busy} onClick={() => ask(s)}>{s}</button>)}
        </div>
      )}
      <div className="space-y-4">
        {turns.map((t, i) => (
          <div key={i} className="space-y-2" data-testid="ask-turn">
            <div className="ms-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-brand px-4 py-2 text-white">{t.q}</div>
            <div className="card max-w-[95%] px-4 py-3 text-sm" data-testid="ask-answer"><Md text={t.a} /></div>
          </div>
        ))}
        {busy && <div className="card w-fit px-4 py-3 text-sm text-muted" data-testid="ask-thinking">Looking at your numbers…</div>}
        <div ref={end} />
      </div>
      {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</p>}
      <form onSubmit={(e) => { e.preventDefault(); ask(q); }} className="sticky bottom-3 flex gap-2 rounded-2xl border border-line bg-white p-2 shadow-sm">
        <input className="input flex-1 !border-0" aria-label="Your question" placeholder="e.g. Which dish should I put in a weekend deal?" value={q} onChange={(e) => setQ(e.target.value)} disabled={!configured} maxLength={1000} />
        <button className="btn" disabled={!configured || busy || q.trim().length < 3}>Ask</button>
      </form>
      <p className="text-xs text-muted">AI can make mistakes — check important numbers on the Sales page.</p>
    </div>
  );
}
