// One code base, two apps: APP_ROLE=platform serves only the portal (any of its addresses), APP_ROLE=restaurants
// never serves it. Starts two extra copies of the built app (ports 3201 and 3202) next to the normal one.
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { sql, check, finish, HOSTS } = require("./lib");

const ROOT = path.resolve(__dirname, "../..");
const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const P = 3201, R = 3202;
const kids = [];
const start = (port, role) => {
  const c = spawn("npx", ["next", "start", "-p", String(port)], { cwd: ROOT, env: { ...process.env, APP_ROLE: role }, stdio: "ignore", detached: true });
  kids.push(c);
};
const stop = () => kids.forEach((c) => { try { process.kill(-c.pid); } catch {} });
/** GET with a chosen Host header; returns status, Location and a bit of the body (redirects not followed). */
const get = (port, host, p, headers = {}) => new Promise((resolve) => {
  const req = http.request({ host: "127.0.0.1", port, path: p, method: "GET", headers: { host: `${host}:${port}`, ...headers } }, (res) => {
    let body = "";
    res.on("data", (d) => (body += d));
    res.on("end", () => resolve({ status: res.statusCode, location: res.headers.location || "", body: body.slice(0, 3000) }));
  });
  req.on("error", () => resolve({ status: 0, location: "", body: "" }));
  req.end();
});
const ready = async (port) => {
  for (let i = 0; i < 60; i++) {
    if ((await get(port, "127.0.0.1", "/platform/login")).status) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};
const cleanup = () => sql(`delete from staff where support_until is not null; delete from platform_audit; delete from auth.users where id = '${ADMIN}'`);

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${ADMIN}', 'roles@platform.test', 'secret123')`);
  sql(`insert into platform_admins (user_id, role) values ('${ADMIN}', 'super_admin') on conflict do nothing`);
  start(P, "platform");
  start(R, "restaurants");
  check(await ready(P) && await ready(R), "platform-only and restaurants-only copies started");
  const cron = { authorization: "Bearer testsecret" };

  // ---- platform app: only the portal, on whatever address it's given
  const home = await get(P, "portal.test.local", "/");
  check(home.status >= 300 && home.status < 400 && home.location.endsWith("/platform"), `platform app: the home page goes to the portal (${home.status} ${home.location})`);
  check((await get(P, "portal.test.local", "/admin")).location.endsWith("/platform"), "…so do staff screens");
  check((await get(P, "portal.test.local", "/api/orders")).status === 404, "…restaurant APIs aren't there");
  check((await get(P, "portal.test.local", "/api/support/enter?t=x")).status === 404, "…nor the restaurant-side support sign-in");
  check((await get(P, "portal.test.local", "/platform/login")).body.includes("Platform sign-in"), "…its own sign-in page is");
  const job = await get(P, "portal.test.local", "/api/cron/billing", cron);
  check(job.status === 200, `…it runs the billing job (${job.status} ${job.body.slice(0, 120)})`);
  check((await get(P, "portal.test.local", "/api/cron/daily-summary", cron)).status === 404, "…but not restaurants' daily summaries");

  // ---- restaurants app: never the portal
  const plat = await get(R, "127.0.0.1", "/platform");
  check(plat.status >= 300 && plat.status < 400 && plat.location.startsWith("http://admin.test.local"), `restaurants app: /platform goes to the portal's own address (${plat.location})`);
  check((await get(R, "127.0.0.1", "/api/platform/me")).status === 404, "…the portal's APIs aren't there");
  check((await get(R, "127.0.0.1", "/api/cron/billing", cron)).status === 404, "…billing is left to the platform app");
  check((await get(R, "127.0.0.1", "/api/billing/webhook")).status === 404, "…and so are invoice payment webhooks");
  check((await get(R, "127.0.0.1", "/")).status === 200, "…the restaurant's menu is");
  check((await get(R, "127.0.0.1", "/api/cron/daily-summary", cron)).status !== 404, "…and its daily summary");

  // ---- signing in on each
  const b = await chromium.launch({ args: HOSTS });
  const a = await (await b.newContext()).newPage();
  await a.goto(`http://portal.test.local:${P}/platform/login`);
  await a.fill("input[type=email]", "roles@platform.test");
  await a.fill("input[type=password]", "secret123");
  await a.click("button:has-text('Sign in')");
  await a.waitForSelector("[data-testid=platform]");
  check(true, "platform user signs in to the platform app");
  const rid = sql("select id from restaurants where is_default");
  const sup = await a.evaluate(async (rid) => {
    const r = await fetch("/api/platform/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restaurant_id: rid, reason: "Role test" }) });
    return r.json();
  }, rid);
  check(/^http:\/\/my-home-kitchen\.test\.local(:\d+)?\/api\/support\/enter\?t=/.test(sup.url || ""), `support login from the platform app hands off to the restaurant's address (${sup.url})`);
  await a.evaluate(() => fetch("/api/platform/support/end", { method: "POST" }));

  const o = await (await b.newContext()).newPage();
  await o.goto(`http://127.0.0.1:${R}/admin/login`);
  await o.fill("input[type=email]", "owner@test.com");
  await o.fill("input[type=password]", "secret123");
  await o.click("button:has-text('Sign in')");
  await o.waitForURL((u) => !u.pathname.endsWith("/login"));
  check(o.url().includes(`:${R}/admin`), "restaurant staff sign in to the restaurants app");
  await b.close();

  stop();
  cleanup();
  finish();
})().catch((e) => { console.error(e); stop(); process.exit(1); });
