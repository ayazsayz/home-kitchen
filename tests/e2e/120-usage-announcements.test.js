// Portal Usage tab (numbers and "needs a look") and announcements to restaurants' staff screens:
// targeting by role and plan, scheduling, dismissing (counted in the portal), ending, and the audit log.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish, PLATFORM, HOSTS, platformLogin } = require("./lib");

const ADMIN = "77777777-7777-7777-7777-777777777777";
const COOK = "77777777-7777-7777-7777-777777777778";
const TRIAL = "77777777-7777-7777-7777-777777777779";
const cleanup = () => {
  sql("delete from announcements; delete from platform_audit");
  sql(`delete from staff where user_id = '${COOK}'; delete from auth.users where id in ('${ADMIN}', '${COOK}'); delete from settings where restaurant_id = '${TRIAL}'; delete from branches where restaurant_id = '${TRIAL}'; delete from restaurants where id = '${TRIAL}'`);
};

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${ADMIN}', 'usage@platform.test', 'secret123'), ('${COOK}', 'cook120@test.com', 'secret123')`);
  sql(`insert into platform_admins (user_id, role) values ('${ADMIN}', 'super_admin') on conflict do nothing`);
  const rid = sql("select id from restaurants where is_default");
  sql(`insert into staff (user_id, name, email, role, active, restaurant_id) values ('${COOK}', 'Cook 120', 'cook120@test.com', 'cook', true, '${rid}')`);
  sql(`insert into restaurants (id, slug, name, status, plan_id, trial_ends_at) values ('${TRIAL}', 'trial-120', 'Trial Grill', 'trial', (select id from plans where code = 'basic'), now() + interval '2 days 1 hour')`);

  const b = await chromium.launch({ args: HOSTS });
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };

  // ---- usage
  const a = await newPage();
  await platformLogin(a, "usage@platform.test");
  await a.goto(`${PLATFORM}/platform`);
  await a.click("[data-testid=tab-usage]");
  await a.waitForSelector("[data-testid=usage-dashboard]");
  const orders30 = sql("select count(*) from orders where status <> 'rejected' and created_at >= now() - interval '29 days'");
  check((await a.textContent("[data-testid='kpi-Orders, 30 days']")).includes(Number(orders30).toLocaleString("en-US")), `30-day orders match the database (${orders30})`);
  check((await a.textContent("[data-testid=attention]")).includes("Trial Grill") && (await a.textContent("[data-testid=attention]")).includes("Trial ends in"), "trial ending soon is flagged");
  check((await a.textContent("[data-testid=usage-table]")).includes("Trial Grill"), "every restaurant is in the usage table");
  const bars = await a.locator("[role=img] > div").count();
  check(bars === 30, `orders chart has 30 days (${bars})`);

  // ---- announcements: one for owners and managers (dismissible), one for Basic only, one scheduled, one important
  await a.click("[data-testid=tab-announcements]");
  const publish = async (title, opts = {}) => {
    await a.click("button:has-text('+ New announcement')");
    await a.fill("#an-title", title);
    await a.fill("#an-body", opts.body ?? "");
    if (opts.level) await a.selectOption("#an-level", opts.level);
    if (opts.plan) await a.check(`[data-plan=${opts.plan}]`);
    if (opts.start) await a.fill("#an-start", opts.start);
    if (opts.notDismissible) await a.uncheck("text=Staff can dismiss it");
    await a.click("button:has-text('Publish')");
    await a.waitForSelector(`[data-testid=announcement-row]:has-text('${title}')`);
  };
  await publish("Deals are here", { body: "Make combos on the Menu page." });
  await publish("Basic only news", { plan: "basic" });
  const tomorrow = new Date(Date.now() + 86400000 + 4 * 3600000).toISOString().slice(0, 16);
  await publish("Coming tomorrow", { start: tomorrow });
  await publish("Maintenance tonight", { level: "warning", notDismissible: true });
  check((await a.textContent("[data-testid=announcement-row]:has-text('Coming tomorrow')")).includes("Scheduled"), "future announcement shows as Scheduled");
  check(sql("select count(*) from platform_audit where action = 'announcement_create'") === "4", "publishing is in the audit log");

  const o = await newPage();
  await login(o);
  await o.goto(`${BASE}/admin`);
  await o.waitForSelector("[data-testid=announcements]");
  const txt = await o.textContent("[data-testid=announcements]");
  check(txt.includes("Deals are here") && txt.includes("Make combos"), "owner sees the announcement");
  check(!txt.includes("Basic only news"), "…not one meant for another plan");
  check(!txt.includes("Coming tomorrow"), "…not one that hasn't started");
  check(txt.includes("Maintenance tonight") && !(await o.isVisible("button[aria-label='Dismiss Maintenance tonight']")), "important one without a dismiss button");

  const c = await newPage();
  await login(c, "cook120@test.com");
  await c.goto(`${BASE}/admin`);
  await c.waitForTimeout(1500);
  check(!(await c.isVisible("text=Deals are here")), "cooks don't see owner/manager announcements");

  await o.click("button[aria-label='Dismiss Deals are here']");
  await o.waitForTimeout(600);
  await o.reload();
  await o.waitForSelector("[data-testid=announcements]");
  check(!(await o.textContent("[data-testid=announcements]")).includes("Deals are here"), "dismissed announcement stays gone");
  const notDismissible = await o.evaluate(async (id) => (await fetch("/api/admin/announcements", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })).status, sql("select id from announcements where title = 'Maintenance tonight'"));
  check(notDismissible === 400, "an announcement that can't be dismissed can't be dismissed through the API");

  await a.reload();
  await a.click("[data-testid=tab-announcements]");
  check((await a.textContent("[data-testid=announcement-row]:has-text('Deals are here') td:nth-child(4)")).trim() === "1", "portal counts who has seen it");
  await a.click("[data-testid=announcement-row]:has-text('Maintenance tonight') button:has-text('End now')");
  await a.waitForTimeout(600);
  await o.reload();
  await o.waitForTimeout(1000);
  check(!(await o.isVisible("text=Maintenance tonight")), "ended announcement disappears");

  const staffCall = await o.evaluate(async () => (await fetch("/api/platform/announcements", { method: "POST", headers: { "content-type": "application/json" }, body: '{"title":"x"}' })).status);
  check(staffCall === 404, "restaurant staff can't publish announcements (the portal API isn't on their address)");
  let direct = "";
  try { sql("set role authenticated; select count(*) from announcements"); } catch (e) { direct = String(e.stderr || e.message); }
  check(/permission denied/.test(direct), "announcements aren't readable directly through the API");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
