// Support login: a platform admin logs in to a restaurant as its owner (with a reason), sees its data, the owner
// sees it and can remove it, it ends on request or when time runs out, and every step is in the audit log.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish, PLATFORM, HOSTS, platformLogin } = require("./lib");

const ADMIN = "66666666-6666-6666-6666-666666666666";
const cleanup = () => {
  sql(`delete from staff where support_until is not null; delete from platform_audit; delete from auth.users where email = 'support@platform.test'`);
  sql("delete from platform_admins where user_id = (select id from auth.users where email = 'owner@test.com')");
};
const supportRow = () => sql(`select count(*) from staff where user_id = '${ADMIN}'`);
const lastAction = () => sql("select action from platform_audit order by id desc limit 1");

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${ADMIN}', 'support@platform.test', 'secret123')`);
  sql(`insert into platform_admins (user_id, role) values ('${ADMIN}', 'super_admin') on conflict do nothing`);
  const rid = sql("select id from restaurants where is_default");
  const name = sql(`select name from restaurants where id = '${rid}'`);
  const staffBefore = sql(`select plan_usage('${rid}')->>'staff'`);

  const b = await chromium.launch({ args: HOSTS });
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };

  // ---- start
  const a = await newPage();
  await platformLogin(a, "support@platform.test");
  await a.goto(`${PLATFORM}/platform`);
  await a.click(`button[aria-label='Log in to ${name}']`);
  const noReason = await a.evaluate(async (rid) => (await fetch("/api/platform/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restaurant_id: rid, reason: "" }) })).status, rid);
  check(noReason === 400, "a reason is required");
  await a.fill("#support-reason", "Owner asked for help with the menu");
  await Promise.all([a.waitForURL(/\/admin/), a.click("button:has-text('Log in as owner')")]);
  await a.waitForSelector("[data-testid=support-bar]");
  const RA = new URL(a.url()).origin; // the restaurant's own address
  check(RA.includes(".test.local") && !RA.includes("admin.test.local"), `support opens on the restaurant's own address (${RA})`);
  check(true, "admin lands in the restaurant's staff area with the support bar");
  check(sql(`select role || '|' || restaurant_id from staff where user_id = '${ADMIN}'`) === `owner|${rid}`, "working as the restaurant's owner");
  check(lastAction() === "support_start" && sql("select details->>'reason' from platform_audit order by id desc limit 1") === "Owner asked for help with the menu", "visit and reason in the audit log");
  await a.goto(`${RA}/admin/menu`);
  await a.waitForTimeout(1500);
  check((await a.textContent("body")).includes("Chicken Biryani"), "admin sees the restaurant's menu (security rules let them in)");
  check(sql(`select plan_usage('${rid}')->>'staff'`) === staffBefore, "support login doesn't count as staff for the plan");

  // ---- the owner sees it and it isn't in the staff list
  const o = await newPage();
  await login(o);
  await o.goto(`${BASE}/admin/staff`);
  await o.waitForSelector("[data-testid=support-note]");
  check((await o.textContent("[data-testid=support-note]")).includes("support@platform.test"), "owner sees that support is logged in");
  check(!(await o.isVisible("td:has-text('Support · support@platform.test')")), "…and it isn't listed as a staff member");

  // ---- end from the bar
  await a.goto(`${RA}/admin`);
  await Promise.all([a.waitForURL(/admin\.test\.local.*\/platform/), a.click("button:has-text('End support login')")]);
  check(await a.isVisible("[data-testid=platform]"), "ending goes back to the portal, still signed in there");
  check(supportRow() === "0" && lastAction() === "support_end", "ending removes the login and is logged");
  await a.goto(`${RA}/admin/menu`);
  check(a.url().endsWith("/admin/login"), "after ending, the admin is signed out of the restaurant's address");

  // ---- runs out
  const start = async () => {
    await a.goto(`${PLATFORM}/platform`);
    const r = await a.evaluate(async (rid) => {
      const x = await fetch("/api/platform/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restaurant_id: rid, reason: "Checking an order" }) });
      return { status: x.status, body: await x.json() };
    }, rid);
    if (r.body.url) await a.goto(r.body.url); // the one-time link signs in on the restaurant's address
    return r.status;
  };
  check(await start() === 200, "start again through the API");
  check(a.url().startsWith(RA) && (await a.isVisible("[data-testid=support-bar]")), "one-time link signs in on the restaurant's address");
  const reused = await a.evaluate(async (u) => (await fetch(u, { redirect: "manual" })).type, `${RA}/api/support/enter?t=nonsense`);
  check(reused === "opaqueredirect", "a made-up sign-in link doesn't work (sent to the login page)");
  sql(`update staff set support_until = now() - interval '1 minute' where user_id = '${ADMIN}'`);
  const blocked = await a.evaluate(async () => (await fetch("/api/admin/staff", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status);
  check(blocked === 403, `expired login can't use staff APIs (${blocked})`);
  await a.goto(`${RA}/admin`);
  await a.waitForSelector("[data-testid=support-expired]");
  check(a.url().includes("/platform"), "expired login is sent back to the portal");
  check(supportRow() === "0" && lastAction() === "support_expired", "…removed and logged as ran out");

  // ---- owner removes it
  check(await start() === 200, "start once more");
  await o.goto(`${BASE}/admin/staff`);
  await o.click("[data-testid=support-note] button:has-text('Remove access')");
  await o.waitForTimeout(800);
  check(supportRow() === "0", "owner can remove support access");
  check(lastAction() === "support_removed" && sql("select details->>'removed_by' from platform_audit order by id desc limit 1") === "owner@test.com", "…logged with who removed it");

  // ---- portal changes are logged too
  await a.goto(`${PLATFORM}/platform`);
  await a.selectOption(`select[aria-label='Status of ${name}']`, "overdue");
  await a.waitForTimeout(500);
  check(sql("select details->'status'->>'from' || '>' || (details->'status'->>'to') from platform_audit where action = 'restaurant_update' order by id desc limit 1") === "active>overdue", "status change logged with before and after");
  await a.selectOption(`select[aria-label='Status of ${name}']`, "active");
  await a.waitForTimeout(500);
  await a.click("[data-testid=tab-audit]");
  check((await a.locator("[data-testid=audit-row]").count()) >= 6, "Audit log tab lists the entries");
  check((await a.textContent("[data-testid=audit-log]")).includes("Owner asked for help with the menu"), "…with the reason");

  // ---- who can't
  const ownerAudit = await o.evaluate(async () => (await fetch("/api/platform/audit")).status);
  check(ownerAudit === 404, "restaurant owners can't reach the audit log (not on their address)");
  let e1 = "", e2 = "";
  try { sql("insert into platform_admins (user_id) select id from auth.users where email = 'owner@test.com'"); } catch (e) { e1 = String(e.stderr || e.message); }
  check(e1.includes("RESTAURANT_STAFF"), "the database won't make a restaurant staff member a platform user");
  try { sql(`insert into staff (user_id, name, email, role, active, restaurant_id) values ('${ADMIN}', 'x', 'support@platform.test', 'cook', true, '${rid}')`); } catch (e) { e2 = String(e.stderr || e.message); }
  check(e2.includes("PLATFORM_USER"), "…nor a platform user a restaurant staff member");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
