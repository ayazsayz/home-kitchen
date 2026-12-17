// Support login: a platform admin logs in to a restaurant as its owner (with a reason), sees its data, the owner
// sees it and can remove it, it ends on request or when time runs out, and every step is in the audit log.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish } = require("./lib");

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
  sql(`insert into platform_admins (user_id) values ('${ADMIN}') on conflict do nothing`);
  const rid = sql("select id from restaurants where is_default");
  const name = sql(`select name from restaurants where id = '${rid}'`);
  const staffBefore = sql(`select plan_usage('${rid}')->>'staff'`);

  const b = await chromium.launch();
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };

  // ---- start
  const a = await newPage();
  await login(a, "support@platform.test");
  await a.goto(`${BASE}/platform`);
  await a.click(`button[aria-label='Log in to ${name}']`);
  const noReason = await a.evaluate(async (rid) => (await fetch("/api/platform/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restaurant_id: rid, reason: "" }) })).status, rid);
  check(noReason === 400, "a reason is required");
  await a.fill("#support-reason", "Owner asked for help with the menu");
  await Promise.all([a.waitForURL(/\/admin/), a.click("button:has-text('Log in as owner')")]);
  await a.waitForSelector("[data-testid=support-bar]");
  check(true, "admin lands in the restaurant's staff area with the support bar");
  check(sql(`select role || '|' || restaurant_id from staff where user_id = '${ADMIN}'`) === `owner|${rid}`, "working as the restaurant's owner");
  check(lastAction() === "support_start" && sql("select details->>'reason' from platform_audit order by id desc limit 1") === "Owner asked for help with the menu", "visit and reason in the audit log");
  await a.goto(`${BASE}/admin/menu`);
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
  await a.goto(`${BASE}/admin`);
  await Promise.all([a.waitForURL(/\/platform/), a.click("button:has-text('End support login')")]);
  check(supportRow() === "0" && lastAction() === "support_end", "ending removes the login and is logged");
  await a.goto(`${BASE}/admin/menu`);
  check(a.url().endsWith("/platform"), "after ending, the restaurant's screens are closed again (back to the portal)");

  // ---- runs out
  const start = () => a.evaluate(async (rid) => (await fetch("/api/platform/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restaurant_id: rid, reason: "Checking an order" }) })).status, rid);
  check(await start() === 200, "start again through the API");
  sql(`update staff set support_until = now() - interval '1 minute' where user_id = '${ADMIN}'`);
  const blocked = await a.evaluate(async () => (await fetch("/api/admin/staff", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status);
  check(blocked === 403, `expired login can't use staff APIs (${blocked})`);
  await a.goto(`${BASE}/admin`);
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
  await a.goto(`${BASE}/platform`);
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
  check(ownerAudit === 403, "restaurant owners can't read the audit log");
  sql("insert into platform_admins (user_id) select id from auth.users where email = 'owner@test.com'");
  const both = await o.evaluate(async (rid) => {
    const r = await fetch("/api/platform/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restaurant_id: rid, reason: "test" }) });
    return { status: r.status, body: await r.json() };
  }, rid);
  check(both.status === 409 && sql("select role from staff where email = 'owner@test.com'") === "owner", "a platform admin who is also staff can't start a support login (their staff login is kept)");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
