// Plans: the portal edits plans and moves a restaurant onto one; screens not in the plan are locked and open the
// Plan page; limits (staff, branches, orders per month) are enforced with clear messages; foodpanda needs the feature.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish, PLATFORM, HOSTS, platformLogin } = require("./lib");

const RID = () => sql("select id from restaurants where is_default");
const cleanup = () => {
  sql("update restaurants set plan_id = (select id from plans where code = 'business') where is_default");
  sql("delete from plans where code = 'tiny'; delete from auth.users where email in ('admin@platform.test', 'extra@test.com')");
};

(async () => {
  cleanup();
  sql("insert into auth.users (id, email, encrypted_password) values ('55555555-5555-5555-5555-555555555555', 'admin@platform.test', 'secret123')");
  sql("insert into platform_admins (user_id, role) values ('55555555-5555-5555-5555-555555555555', 'super_admin') on conflict do nothing");
  const rid = RID();
  check(sql(`select p.code from restaurants r join plans p on p.id = r.plan_id where r.id = '${rid}'`) === "business", "existing restaurant starts on Business (keeps everything)");

  const b = await chromium.launch({ args: HOSTS });
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };

  // ---- portal: new plan "Tiny" — no extra screens, staff and orders right at today's numbers
  const staffNow = Number(sql(`select count(*) from staff where restaurant_id = '${rid}' and active`));
  const ordersNow = Number(sql(`select count(*) from orders where restaurant_id = '${rid}' and created_at >= (date_trunc('month', now() at time zone 'Asia/Karachi') at time zone 'Asia/Karachi')`));
  const branchesNow = Number(sql(`select count(*) from branches where restaurant_id = '${rid}' and active`));
  const p = await newPage();
  await platformLogin(p, "admin@platform.test");
  await p.goto(`${PLATFORM}/platform`);
  await p.click("[data-testid=tab-plans]");
  check((await p.locator("[data-testid=plan-row]").count()) >= 3, "Plans tab lists Basic, Pro and Business");
  await p.click("button:has-text('+ New plan')");
  await p.fill("#pl-name", "Tiny");
  await p.fill("#pl-code", "tiny");
  await p.fill("#pl-monthly", "1000");
  await p.fill("#pl-max_branches", String(branchesNow));
  await p.fill("#pl-max_staff", String(staffNow));
  await p.fill("#pl-max_orders_month", String(ordersNow + 1));
  await p.fill("#pl-max_menu_items", "");
  await p.check("[data-feature=reviews]");
  await p.click("button:has-text('Save plan')");
  await p.waitForSelector("[data-testid=plan-row]:has-text('Tiny')");
  check(sql("select max_staff || '|' || coalesce(max_menu_items::text, 'none') || '|' || array_to_string(features, ',') from plans where code = 'tiny'") === `${staffNow}|none|reviews`, "plan saved with its limits (empty = unlimited) and screens");

  // move the restaurant onto it
  await p.click("[data-testid=tab-restaurants]");
  const tinyId = sql("select id from plans where code = 'tiny'");
  const name = sql(`select name from restaurants where id = '${rid}'`);
  await p.selectOption(`select[aria-label='Plan of ${name}']`, tinyId);
  await p.waitForTimeout(600);
  check(sql(`select plan_id from restaurants where id = '${rid}'`) === tinyId, "restaurant moved to Tiny from the portal");
  // a plan in use can't be deleted
  await p.click("[data-testid=tab-plans]");
  const del = await p.evaluate(async (id) => (await fetch(`/api/platform/plans/${id}`, { method: "DELETE" })).status, tinyId);
  check(del === 409, "a plan restaurants are on can't be deleted");

  // ---- restaurant side
  const o = await newPage();
  await login(o);
  await o.goto(`${BASE}/admin/stock`);
  await o.waitForSelector("[data-testid=plan-page]");
  check(o.url().includes("/admin/plan") && o.url().includes("need=stock"), "a screen not in the plan opens the Plan page");
  check((await o.textContent("[data-testid=plan-need]")).includes("Stock"), "…saying which feature is missing");
  check((await o.textContent("[data-testid=plan-name]")) === "Tiny", "Plan page shows the current plan");
  check((await o.textContent("[data-testid=usage-staff]")).includes(`${staffNow} of ${staffNow}`), "…and usage against the limits");
  check(await o.isVisible("nav a:has-text('Stock 🔒')"), "locked screens show a lock in the menu");
  check(!(await o.isVisible("nav a:has-text('Reviews 🔒')")), "included screens aren't locked");
  check(await o.isVisible("[data-testid=plan-warning]"), "owner sees a note when a limit is reached");
  await o.goto(`${BASE}/admin/reviews`);
  check(o.url().endsWith("/admin/reviews"), "included screen opens normally");
  await o.goto(`${BASE}/admin/new-order`);
  await o.waitForSelector("[data-testid=pos]");
  check(!(await o.isVisible("text=🐼")), "foodpanda button hidden in the POS without the feature");

  // ---- limits
  const staff = await o.evaluate(async () => {
    const r = await fetch("/api/admin/staff", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Extra", email: "extra@test.com", password: "secret123", role: "cook" }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  });
  check(staff.status === 403 && /plan allows/.test(staff.body.error || ""), `staff limit: "${staff.body.error}"`);
  check(sql("select count(*) from auth.users where email = 'extra@test.com'") === "0", "…and no stray login left behind");
  let branchErr = "";
  try { sql(`insert into branches (restaurant_id, name, slug) values ('${rid}', 'Over', 'over')`); } catch (e) { branchErr = String(e.stderr || e.message); }
  check(branchErr.includes("PLAN_LIMIT:branches"), "branch limit enforced in the database");

  const item = sql(`select id from menu_items where restaurant_id = '${rid}' and available and deal is null and coalesce(jsonb_array_length(option_groups), 0) = 0 limit 1`);
  const post = (body) => o.evaluate(async (body) => {
    const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, body);
  const fp = await post({ source: "foodpanda", external_ref: "FP-PLAN-1", order_type: "pickup", items: [{ id: item, qty: 1 }] });
  check(fp.status === 403, `foodpanda orders refused without the feature (${fp.status})`);
  const walk = { source: "walkin", order_type: "pickup", customer_name: "Plan Test", customer_phone: "03001110099", items: [{ id: item, qty: 1 }] };
  const ok = await post(walk);
  check(ok.status === 200, `last order within the month's limit accepted (${ok.status} ${JSON.stringify(ok.body).slice(0, 80)})`);
  const over = await post(walk);
  check(over.status === 403 && over.body.code === "plan_limit" && /order limit/.test(over.body.error), `order over the limit refused: "${over.body.error}"`);

  // ---- back to Business; Tiny can now be deleted
  await p.click("[data-testid=tab-restaurants]");
  await p.selectOption(`select[aria-label='Plan of ${name}']`, sql("select id from plans where code = 'business'"));
  await p.waitForTimeout(600);
  await o.goto(`${BASE}/admin/stock`);
  check(o.url().endsWith("/admin/stock"), "on Business the screen opens again");
  await p.click("[data-testid=tab-plans]");
  await p.click("[data-testid=plan-row]:has-text('Tiny') button:has-text('Delete')");
  await p.waitForTimeout(800);
  check(sql("select count(*) from plans where code = 'tiny'") === "0", "unused plan deleted");

  await b.close();
  if (ok.body.id) sql(`delete from order_items where order_id = '${ok.body.id}'; delete from orders where id = '${ok.body.id}'`);
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
