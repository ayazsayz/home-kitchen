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
const sql = (q) => execSync(`psql -tAc "${q.replace(/"/g, '\\"')}"`).toString().trim();
const userObj = (id, email) => ({ id, aud: "authenticated", role: "authenticated", email, app_metadata: { provider: "email" }, user_metadata: {}, created_at: new Date().toISOString() });
const session = (id, email) => {
  const now = Math.floor(Date.now() / 1000);
  return { access_token: jwt({ sub: id, email, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600 }), token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: `r.${id}.${email}`, user: userObj(id, email) };
};
const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }); res.end(body === undefined ? "" : JSON.stringify(body)); };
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
    send(res, 404, { message: "not here" });
  });
});
server.listen(Number(process.env.GATEWAY_PORT || 54321));
module.exports = { jwt };
