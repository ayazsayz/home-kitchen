// Branches: customers pick a branch (its prices, sold-out dishes, delivery areas, opening), orders and stock belong
// to their branch, staff switch branch in the menu bar, and staff limited to one branch only see that branch.
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const { BASE, sql, check, finish } = require("./lib");

const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, "../../.env.local"), "utf8").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const API = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const cleanup = () => {
  sql("delete from orders where branch_id in (select id from branches where slug = 'gulshan'); delete from orders where customer_name like 'Branch %'");
  sql("delete from stock_moves where branch_id in (select id from branches where slug = 'gulshan'); delete from branches where slug = 'gulshan'");
  sql("delete from recipe_lines where stock_item_id in (select id from stock_items where name = 'Branch Rice'); delete from stock_items where name = 'Branch Rice'");
  sql("delete from delivery_zones where name in ('Gulshan Block 13', 'Everywhere'); delete from auth.users where email = 'cook-main@test.com'");
};

(async () => {
  cleanup();
  const rid = sql("select id from restaurants where is_default");
  const mainB = sql(`select id from branches where restaurant_id = '${rid}' and is_main`);
  const gul = sql(`insert into branches (restaurant_id, name, slug, address) values ('${rid}', 'Gulshan', 'gulshan', 'Block 13, Gulshan') returning id`);
  const biryani = sql(`select id from menu_items where restaurant_id = '${rid}' and name = 'Chicken Biryani'`);
  const samosa = sql(`select id from menu_items where restaurant_id = '${rid}' and name = 'Samosa (2 pcs)'`);
  sql(`update menu_items set available = true, option_groups = '[]' where restaurant_id = '${rid}'; update settings set is_open = true, auto_hours = false, allow_asap = true, loyalty_enabled = false, max_orders_phone = 0, max_orders_device = 0 where restaurant_id = '${rid}'`);
  sql(`insert into branch_menu (branch_id, menu_item_id, restaurant_id, price) values ('${gul}', '${biryani}', '${rid}', 30)`);
  sql(`insert into branch_menu (branch_id, menu_item_id, restaurant_id, available) values ('${gul}', '${samosa}', '${rid}', false)`);
  sql(`delete from delivery_zones where restaurant_id = '${rid}'`);
  const zGul = sql(`insert into delivery_zones (name, fee, active, restaurant_id, branch_id) values ('Gulshan Block 13', 100, true, '${rid}', '${gul}') returning id`);
  const zAll = sql(`insert into delivery_zones (name, fee, active, restaurant_id) values ('Everywhere', 50, true, '${rid}') returning id`);
  const rice = sql(`insert into stock_items (name, unit, qty, restaurant_id) values ('Branch Rice', 'kg', 15, '${rid}') returning id`);
  sql(`insert into stock_levels (branch_id, stock_item_id, restaurant_id, qty) values ('${mainB}', '${rice}', '${rid}', 10), ('${gul}', '${rice}', '${rid}', 5)`);
  sql(`insert into recipe_lines (menu_item_id, stock_item_id, qty) values ('${biryani}', '${rice}', 0.2) on conflict do nothing`);

  const b = await chromium.launch();
  const page = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    return p;
  };

  // ---- customers
  const c = await page();
  await c.goto(`${BASE}/`);
  check(await c.isVisible("[data-testid=branch-picker]"), "customers can choose the branch");
  const priceOf = async (name) => (await c.locator(`[data-testid=dish-grid] li:has-text("${name}")`).first().textContent()) || "";
  check((await priceOf("Chicken Biryani")).includes("28"), "main branch: menu price 28");
  await Promise.all([c.waitForEvent("load"), c.selectOption("#branch", gul)]);
  await c.waitForSelector("[data-testid=branch-picker]");
  check((await priceOf("Chicken Biryani")).includes("30"), "Gulshan: its own price 30");
  check(/sold out/i.test(await priceOf("Samosa")), "Gulshan: Samosa sold out there");

  const post = (body) => c.evaluate(async (body) => {
    const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, { customer_name: "Branch Customer", customer_phone: "03004445566", order_type: "pickup", ...body });
  const o1 = await post({ items: [{ id: biryani, qty: 1 }] });
  check(o1.status === 200 && sql(`select branch_id || '|' || total::int from orders where id = '${o1.body.id}'`) === `${gul}|30`, "order from Gulshan: saved to Gulshan at Gulshan's price");
  const o2 = await post({ items: [{ id: biryani, qty: 1 }], branch_id: mainB });
  check(o2.status === 200 && sql(`select branch_id || '|' || total::int from orders where id = '${o2.body.id}'`) === `${mainB}|28`, "same dish from the main branch: main price");
  const sold = await post({ items: [{ id: samosa, qty: 1 }] });
  check(sold.status === 400, "can't order a dish that's sold out at this branch");
  const zoneMain = await post({ order_type: "delivery", address: "x", zone_id: zGul, items: [{ id: biryani, qty: 1 }], branch_id: mainB });
  check(zoneMain.status === 400, "a Gulshan-only delivery area isn't offered by the main branch");
  const zoneGul = await post({ order_type: "delivery", address: "x", zone_id: zGul, items: [{ id: biryani, qty: 1 }] });
  check(zoneGul.status === 200 && sql(`select delivery_fee::int from orders where id = '${zoneGul.body.id}'`) === "100", "…but is at Gulshan");
  const zoneAll = await post({ order_type: "delivery", address: "x", zone_id: zAll, items: [{ id: biryani, qty: 1 }], branch_id: mainB });
  check(zoneAll.status === 200, "areas for every branch work everywhere");

  // stock comes out of the order's branch
  sql(`update orders set status = 'completed' where id = '${o1.body.id}'`);
  const lv = sql(`select (select qty from stock_levels where branch_id = '${gul}' and stock_item_id = '${rice}')::numeric(10,1) || '|' || (select qty from stock_levels where branch_id = '${mainB}' and stock_item_id = '${rice}')::numeric(10,1) || '|' || (select qty from stock_items where id = '${rice}')::numeric(10,1)`);
  check(lv === "4.8|10.0|14.8", `completed Gulshan order takes stock from Gulshan only (gulshan|main|total = ${lv})`);

  // a closed branch
  sql(`update branches set is_open = false where id = '${gul}'`);
  const closed = await post({ items: [{ id: biryani, qty: 1 }] });
  check(closed.status >= 400, `Gulshan switched off: no orders there (${closed.status})`);
  sql(`update branches set is_open = true where id = '${gul}'`);

  // ---- staff: branch switcher
  const s = await page();
  await s.goto(`${BASE}/admin/login`); await s.fill("input[type=email]", "owner@test.com"); await s.fill("input[type=password]", "secret123");
  await s.click("button:has-text('Sign in')"); await s.waitForURL((u) => !u.pathname.endsWith("/login"));
  await s.goto(`${BASE}/admin`);
  await s.waitForSelector("select[aria-label=Branch]");
  check(await s.inputValue("select[aria-label=Branch]") === "all", "owner starts on All branches");
  const orderNos = (id) => sql(`select order_no from orders where id = '${id}'`);
  await s.waitForTimeout(1500);
  let board = await s.textContent("body");
  check(board.includes(`#${orderNos(o2.body.id)}`) && board.includes(`#${orderNos(zoneGul.body.id)}`), "All branches: board shows both branches' orders");
  await Promise.all([s.waitForEvent("load"), s.selectOption("select[aria-label=Branch]", gul)]); // the switcher reloads the page
  await s.waitForTimeout(1500);
  board = await s.textContent("body");
  check(board.includes(`#${orderNos(zoneGul.body.id)}`) && !board.includes(`#${orderNos(o2.body.id)}`), "Gulshan chosen: board shows only Gulshan's orders");
  // POS in Gulshan: Gulshan prices, order lands in Gulshan
  await s.goto(`${BASE}/admin/new-order`);
  await s.waitForSelector("[data-testid=pos]");
  check((await s.textContent("button[aria-label='Add Chicken Biryani']")).includes("30"), "POS shows Gulshan's price");
  await s.click("button[aria-label='Add Chicken Biryani']");
  await s.click("button[role=radio]:has-text('Walk-in')").catch(() => {});
  await s.fill("#no-phone", "03007778899"); await s.fill("#no-name", "Branch Walkin");
  await s.click("button:has-text('Place order')");
  await s.waitForSelector("[data-testid=new-order-done]", { timeout: 10000 }).catch(() => {});
  check(sql("select branch_id || '|' || total::int from orders where customer_name = 'Branch Walkin'") === `${gul}|30`, "POS order saved to Gulshan at Gulshan's price");

  // ---- a cook who only works at the main branch
  sql("insert into auth.users (id, email, encrypted_password) values ('66666666-6666-6666-6666-666666666666', 'cook-main@test.com', 'secret123')");
  sql(`insert into staff (user_id, name, email, role, active, restaurant_id, branch_ids) values ('66666666-6666-6666-6666-666666666666', 'Main cook', 'cook-main@test.com', 'cook', true, '${rid}', array['${mainB}']::uuid[])`);
  const tok = await (await fetch(`${API}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: "cook-main@test.com", password: "secret123" }) })).json();
  const rows = await (await fetch(`${API}/rest/v1/orders?select=branch_id`, { headers: { apikey: ANON, authorization: `Bearer ${tok.access_token}` } })).json();
  check(rows.length > 0 && rows.every((r) => r.branch_id === mainB), `main-branch cook only sees main-branch orders (${rows.length})`);
  const upd = await (await fetch(`${API}/rest/v1/orders?id=eq.${zoneGul.body.id}`, { method: "PATCH", headers: { apikey: ANON, authorization: `Bearer ${tok.access_token}`, "content-type": "application/json", prefer: "return=representation" }, body: JSON.stringify({ status: "accepted" }) })).json();
  check(Array.isArray(upd) && upd.length === 0, "…and can't change Gulshan's orders");
  const k = await page();
  await k.goto(`${BASE}/admin/login`); await k.fill("input[type=email]", "cook-main@test.com"); await k.fill("input[type=password]", "secret123");
  await k.click("button:has-text('Sign in')"); await k.waitForURL((u) => !u.pathname.endsWith("/login"));
  await k.waitForTimeout(1000);
  check(!(await k.isVisible("select[aria-label=Branch]")), "no branch switcher for staff with one branch");

  await b.close();
  cleanup();
  sql(`update menu_items set price = 28 where id = '${biryani}'`);
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
