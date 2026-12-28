// Test-only Supabase stand-in: /rest/v1 → PostgREST, /auth/v1 password login with JWTs.
// Database connection comes from the standard PG* environment variables (see setup.sh).
const http = require("http");
const crypto = require("crypto");
const { execSync } = require("child_process");
const SECRET = process.env.JWT_SECRET || "test-secret-test-secret-test-secret-123";
const REST = Number(process.env.PGRST_PORT || 3001);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (p) => { const h = b64({ alg: "HS256", typ: "JWT" }), b = b64(p); return `${h}.${b}.${crypto.createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url")}`; };
const decode = (t) => { try { return JSON.parse(Buffer.from(t.split(".")[1], "base64url")); } catch { return null; } };
const sql = (q) => execSync(`psql -qtAc "${q.replace(/"/g, '\\"')}"`).toString().trim();
const userObj = (id, email) => ({ id, aud: "authenticated", role: "authenticated", email, app_metadata: { provider: "email" }, user_metadata: {}, created_at: new Date().toISOString() });
const session = (id, email) => {
  const now = Math.floor(Date.now() / 1000);
  return { access_token: jwt({ sub: id, email, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600 }), token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: `r.${id}.${email}`, user: userObj(id, email) };
};
const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }); res.end(body === undefined ? "" : JSON.stringify(body)); };
const stripeSessions = new Map();
const links = new Map();
const aiCalls = [];
const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") return send(res, 204);
  const url = new URL(req.url, "http://x");
  let raw = ""; req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (url.pathname.startsWith("/rest/v1")) {
      const headers = { ...req.headers, host: `127.0.0.1:${REST}` };
      if (!headers.authorization && headers.apikey) headers.authorization = `Bearer ${headers.apikey}`;
      const p = http.request({ host: "127.0.0.1", port: REST, path: url.pathname.replace("/rest/v1", "") + url.search, method: req.method, headers }, (r) => {
        res.writeHead(r.statusCode, { ...r.headers, "access-control-allow-origin": "*" }); r.pipe(res);
      });
      p.on("error", () => send(res, 502, { message: "rest down" }));
      return p.end(raw);
    }
    if (url.pathname === "/auth/v1/token") {
      const b = JSON.parse(raw || "{}");
      if (url.searchParams.get("grant_type") === "password") {
        const row = sql(`select id||'|'||email from auth.users where lower(email)=lower('${String(b.email).replace(/'/g, "")}') and encrypted_password='${String(b.password).replace(/'/g, "")}'`);
        if (!row) return send(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", msg: "Invalid login credentials" });
        const [id, email] = row.split("|"); return send(res, 200, session(id, email));
      }
      const [, id, email] = String(b.refresh_token || "").split(".");
      return id ? send(res, 200, session(id, email)) : send(res, 400, { error: "invalid_grant" });
    }
    if (url.pathname === "/auth/v1/user") {
      const c = decode(String(req.headers.authorization || "").replace(/^Bearer /, ""));
      if (!c?.sub) return send(res, 401, { msg: "not signed in" });
      return send(res, 200, userObj(c.sub, c.email));
    }
    if (url.pathname === "/auth/v1/logout") return send(res, 204);
    // one-time sign-in links (support login hand-off): generate_link (service role) → verify with the hashed token
    if (url.pathname === "/auth/v1/admin/generate_link") {
      if (decode(String(req.headers.authorization || "").replace(/^Bearer /, ""))?.role !== "service_role") return send(res, 403, { msg: "service role only" });
      const b = JSON.parse(raw || "{}");
      const row = sql(`select id||'|'||email from auth.users where lower(email) = lower('${String(b.email).replace(/'/g, "''")}')`);
      if (!row) return send(res, 404, { msg: "User not found" });
      const [id, email] = row.split("|");
      const hashed = crypto.randomBytes(16).toString("hex");
      links.set(hashed, { id, email, at: Date.now() });
      return send(res, 200, { ...userObj(id, email), action_link: `http://x/verify?token=${hashed}`, hashed_token: hashed, email_otp: "000000", redirect_to: "", verification_type: b.type || "magiclink" });
    }
    if (url.pathname === "/auth/v1/verify" && req.method === "POST") {
      const b = JSON.parse(raw || "{}");
      const l = links.get(b.token_hash);
      links.delete(b.token_hash); // one time only
      if (!l || Date.now() - l.at > 3600000) return send(res, 403, { code: 403, error_code: "otp_expired", msg: "Email link is invalid or has expired" });
      return send(res, 200, session(l.id, l.email));
    }
    // service-role user admin (create / delete / update password) — enough for staff and onboarding
    if (url.pathname.startsWith("/auth/v1/admin/users")) {
      const role = decode(String(req.headers.authorization || "").replace(/^Bearer /, ""))?.role;
      if (role !== "service_role") return send(res, 403, { msg: "service role only" });
      const id = url.pathname.split("/")[5];
      const q = (v) => String(v ?? "").replace(/'/g, "''");
      if (req.method === "POST" && !id) {
        const b = JSON.parse(raw || "{}");
        if (sql(`select count(*) from auth.users where lower(email) = lower('${q(b.email)}')`) !== "0")
          return send(res, 422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
        const newId = sql(`insert into auth.users (email, encrypted_password) values (lower('${q(b.email)}'), '${q(b.password)}') returning id`).split("\n")[0];
        return send(res, 200, userObj(newId, String(b.email).toLowerCase()));
      }
      if (req.method === "DELETE" && id) { sql(`delete from auth.users where id = '${q(id)}'`); return send(res, 200, {}); }
      if (req.method === "PUT" && id) {
        const b = JSON.parse(raw || "{}");
        if (b.password) sql(`update auth.users set encrypted_password = '${q(b.password)}' where id = '${q(id)}'`);
        return send(res, 200, userObj(id, sql(`select email from auth.users where id = '${q(id)}'`)));
      }
    }
    // ---- a stand-in Claude API (AI tests): reads the menu from the system prompt and matches dish / option names in
    // the message with plain text matching — enough to test the plumbing, checks and screens without a real model.
    if (url.pathname === "/anthropic/v1/messages" && req.method === "POST") {
      if (req.headers["x-api-key"] !== "sk-ant-test") return send(res, 401, { type: "error", error: { type: "authentication_error", message: "bad key" } });
      const b = JSON.parse(raw || "{}");
      aiCalls.push(b);
      const usage = { input_tokens: Math.round(JSON.stringify(b).length / 4), output_tokens: 120 };
      const tool = b.tool_choice?.type === "tool" ? b.tool_choice.name : null;
      const userText = String(typeof b.messages?.[b.messages.length - 1]?.content === "string" ? b.messages[b.messages.length - 1].content : "");
      if (tool === "fill_order") {
        const menu = JSON.parse((String(b.system).match(/<menu>\s*([\s\S]*?)\s*<\/menu>/) || [])[1] || "[]");
        const msg = (userText.match(/"""\n([\s\S]*?)\n"""/) || [])[1] || userText;
        const low = msg.toLowerCase();
        const lines = [];
        const used = new Set();
        // deals first, so the dishes picked inside a deal aren't read again as separate dishes
        const order = [...menu].sort((x, y) => (y.deal ? 1 : 0) - (x.deal ? 1 : 0) || y.name.length - x.name.length);
        for (const m of order) {
          const n = m.name.toLowerCase();
          const at = low.indexOf(n);
          if (at < 0 || [...used].some((u) => u.includes(n))) continue;
          used.add(n);
          const before = low.slice(Math.max(0, at - 6), at);
          const qty = Number((before.match(/(\d+)\s*x?\s*$/) || [])[1] || 1);
          const after = low.slice(at, at + 80);
          const choice_ids = (m.options || []).flatMap((g) => g.choices.filter((c) => after.includes(c.name.toLowerCase())).map((c) => c.id));
          const deal_picks = (m.deal || []).filter((s) => s.slot_id).map((s) => ({ slot_id: s.slot_id, item_ids: s.choose_from.filter((c) => after.includes(c.name.toLowerCase())).map((c) => c.item_id).slice(0, s.pieces) })).filter((p) => p.item_ids.length);
          for (const p of deal_picks) for (const id of p.item_ids) used.add((menu.find((x) => x.id === id) || {}).name?.toLowerCase() || "");
          const note = (after.match(/no [a-z]+/) || [])[0];
          lines.push({ item_id: m.id, qty, choice_ids, ...(deal_picks.length ? { deal_picks } : {}), ...(note ? { note } : {}) });
        }
        if (low.includes("inject")) lines.push({ item_id: "not-a-real-dish", qty: 3 }, { item_id: menu[0].id, qty: 1, choice_ids: ["made-up-choice"] });
        const unmatched = msg.split("\n").filter((l) => /^\s*\d+\s+[a-z]/i.test(l) && !menu.some((m) => l.toLowerCase().includes(m.name.toLowerCase()))).map((l) => l.trim());
        const phone = (msg.match(/(\+?\d[\d\s-]{9,}\d)/) || [])[1] || "";
        const name = ((msg.match(/name[:\s]+([A-Za-z ]+)/i) || [])[1] || "").trim();
        const address = ((msg.match(/(?:address|deliver to)[:\s]+(.+)/i) || [])[1] || "").trim();
        const order_type = /pick ?up/i.test(msg) ? "pickup" : address ? "delivery" : "";
        const input = { lines, customer: { name, phone, address, order_type }, notes: /asap/i.test(msg) ? "ASAP please" : "", unmatched };
        return send(res, 200, { id: "msg_test", type: "message", role: "assistant", model: b.model, stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "toolu_test", name: "fill_order", input }] });
      }
      // "ask your business": first ask for top dishes over the last 30 days, then answer from what the tool returned
      if ((b.tools || []).some((t) => t.name === "sales_by")) {
        const lastMsg = b.messages[b.messages.length - 1];
        const result = Array.isArray(lastMsg.content) ? lastMsg.content.find((c) => c.type === "tool_result") : null;
        if (!result) {
          const today = (String(b.system).match(/Today is (\d{4}-\d{2}-\d{2})/) || [])[1];
          const from = new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10);
          return send(res, 200, { id: "msg_test", type: "message", role: "assistant", model: b.model, stop_reason: "tool_use", usage,
            content: [{ type: "text", text: "Let me check." }, { type: "tool_use", id: "toolu_ask1", name: "sales_by", input: { from, to: today, group_by: "dish", top: 3 } }] });
        }
        const data = JSON.parse(result.content);
        const top = data.rows[0];
        const text = top
          ? `**Top seller: ${top.key}** — ${top.qty} sold, revenue ${top.revenue} (${data.range.from} to ${data.range.to}).\n\n- Orders: ${data.total_orders}\n- Revenue: ${data.total_revenue}\n\n| Dish | Sold |\n|---|---|\n${data.rows.map((r) => `| ${r.key} | ${r.qty} |`).join("\n")}`
          : "No sales in that period yet.";
        return send(res, 200, { id: "msg_test", type: "message", role: "assistant", model: b.model, stop_reason: "end_turn", usage, content: [{ type: "text", text }] });
      }
      return send(res, 200, { id: "msg_test", type: "message", role: "assistant", model: b.model, stop_reason: "end_turn", usage, content: [{ type: "text", text: `Stand-in answer to: ${userText.slice(0, 80)}` }] });
    }
    if (url.pathname === "/anthropic/_calls") return send(res, 200, aiCalls);
    // ---- a stand-in Stripe Checkout (billing tests): create / read sessions, and a payment page with Pay / Cancel
    if (url.pathname.startsWith("/stripe/")) {
      const parts = url.pathname.split("/"); // ["", "stripe", "v1", "checkout", "sessions", id] or ["", "stripe", "pay", id, action]
      if (parts[2] === "v1") {
        if (!String(req.headers.authorization || "").startsWith("Bearer sk_")) return send(res, 401, { error: { message: "bad key" } });
        if (req.method === "POST" && parts[4] === "sessions" && !parts[5]) {
          const f = new URLSearchParams(raw);
          const id = `cs_test_${crypto.randomBytes(6).toString("hex")}`;
          stripeSessions.set(id, { id, status: "open", payment_status: "unpaid", success_url: f.get("success_url"), cancel_url: f.get("cancel_url"),
            amount_total: Number(f.get("line_items[0][price_data][unit_amount]")), currency: f.get("line_items[0][price_data][currency]"), name: f.get("line_items[0][price_data][product_data][name]") });
          return send(res, 200, { id, url: `http://127.0.0.1:${process.env.GATEWAY_PORT || 54321}/stripe/pay/${id}` });
        }
        const s = stripeSessions.get(parts[5]);
        return s ? send(res, 200, s) : send(res, 404, { error: { message: "No such checkout.session" } });
      }
      if (parts[2] === "pay") {
        const s = stripeSessions.get(parts[3]);
        if (!s) return send(res, 404, { message: "no session" });
        if (parts[4] === "pay") { s.status = "complete"; s.payment_status = "paid"; res.writeHead(302, { location: s.success_url }); return res.end(); }
        if (parts[4] === "cancel") { res.writeHead(302, { location: s.cancel_url }); return res.end(); }
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<h1>Test card payment</h1><p id="what">${s.name}</p><p id="amount">${s.currency} ${s.amount_total}</p><a id="pay" href="/stripe/pay/${s.id}/pay">Pay</a> <a id="cancel" href="/stripe/pay/${s.id}/cancel">Cancel</a>`);
      }
    }
    send(res, 404, { message: "not here" });
  });
});
server.listen(Number(process.env.GATEWAY_PORT || 54321));
module.exports = { jwt };
