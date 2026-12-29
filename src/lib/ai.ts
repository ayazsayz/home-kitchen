import "server-only";
import { supabaseAdmin } from "./supabase-server";

/**
 * AI features through the Claude API (server only — the key never reaches a browser).
 *   ANTHROPIC_API_KEY   the platform's key (empty = AI switched off everywhere)
 *   AI_MODEL_FAST       quick everyday tasks (default claude-haiku-5-5)
 *   AI_MODEL_SMART      analysis (default claude-sonnet-5-5)
 *   AI_API_BASE         only for tests (a stand-in API)
 * Each request is logged in ai_usage; the restaurant's plan decides whether it has AI ("ai" feature) and how many
 * requests a month (plans.max_ai_month).
 */

export const aiConfigured = () => !!process.env.ANTHROPIC_API_KEY;
export const MODEL_FAST = () => process.env.AI_MODEL_FAST || "claude-haiku-5-5";
export const MODEL_SMART = () => process.env.AI_MODEL_SMART || "claude-sonnet-5-5";

export type AiMessage = { role: "user" | "assistant"; content: string | unknown[] };
export type AiTool = { name: string; description: string; input_schema: Record<string, unknown> };
type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
export type AiReply = { content: Block[]; usage: { input_tokens: number; output_tokens: number }; stop_reason: string; model: string };

export class AiError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

/** One Claude API call. */
export async function claude(req: { model: string; system: string; messages: AiMessage[]; max_tokens?: number; tools?: AiTool[]; tool_choice?: { type: "tool"; name: string } | { type: "auto" } }): Promise<AiReply> {
  if (!aiConfigured()) throw new AiError("AI isn't set up on this platform", 503);
  const base = (process.env.AI_API_BASE || "https://api.anthropic.com").replace(/\/+$/, "");
  const r = await fetch(`${base}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ max_tokens: 2000, ...req }),
    signal: AbortSignal.timeout(60000),
  }).catch((e) => {
    throw new AiError(`AI service unreachable: ${e.message}`);
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("claude", r.status, body);
    throw new AiError(r.status === 429 || r.status === 529 ? "The AI service is busy — try again in a minute" : "The AI service had a problem — try again");
  }
  return body as AiReply;
}

/** The first tool call's input in a reply (for forced tool use = structured output). */
export const toolInput = <T>(reply: AiReply, name: string): T | null =>
  (reply.content.find((b) => b.type === "tool_use" && b.name === name) as { input: T } | undefined)?.input ?? null;

export const replyText = (reply: AiReply) => reply.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n").trim();

/** Can this restaurant use AI right now? Plan feature + monthly limit. Returns an error message, or null when allowed. */
export async function aiBlocked(rid: string): Promise<string | null> {
  if (!aiConfigured()) return "AI isn't set up on this platform yet.";
  const db = supabaseAdmin();
  const { data: r } = await db.from("restaurants").select("ai_access, ai_limit, plans(features, max_ai_month)").eq("id", rid).maybeSingle();
  const plan = r?.plans as unknown as { features: string[]; max_ai_month: number | null } | null;
  if (r?.ai_access === "off") return "AI is switched off for this restaurant. Ask your provider to switch it on.";
  if (r?.ai_access !== "on" && plan && !plan.features.includes("ai")) return "AI isn't in your plan. See the Plan page to upgrade.";
  const max = r?.ai_limit ?? plan?.max_ai_month ?? null; // the platform's limit for this restaurant, else the plan's
  if (max != null) {
    const from = new Date();
    from.setUTCDate(1);
    from.setUTCHours(0, 0, 0, 0);
    const { count } = await db.from("ai_usage").select("id", { count: "exact", head: true }).eq("restaurant_id", rid).gte("created_at", from.toISOString());
    if ((count ?? 0) >= max) return `This month's AI limit (${max} requests) has been reached.`;
  }
  return null;
}

export async function logAi(rid: string | null, userId: string | null, feature: string, reply: AiReply | null, ok = true) {
  await supabaseAdmin().from("ai_usage").insert({
    restaurant_id: rid, user_id: userId, feature, model: reply?.model ?? "", ok,
    input_tokens: reply?.usage?.input_tokens ?? 0, output_tokens: reply?.usage?.output_tokens ?? 0,
  });
}
