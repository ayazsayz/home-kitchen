// Multi-restaurant routing: the web address picks the restaurant (pizza.test.local → Pizza Place), customers only see
// and order from that restaurant, and staff screens only show their own restaurant's data.
const { chromium } = require("playwright");
const { BASE, sql, check, finish } = require("./lib");

const port = new URL(BASE).port || "80";
const PIZZA = `http://pizza.test.local:${port}`;
const GHOST = `http://nobody.test.local:${port}`;

async function signIn(page, base, email) {
  await page.goto(`${base}/admin/login`);
  await page.fill("input[type=email]", email);
  await page.fill("input[type=password]", "secret123");
  await page.click("button:has-text('Sign in')");
  await page.waitForURL((u) => !u.pathname.endsWith("/login"));
}

(async () => {
  // ---- a second restaurant, reachable at pizza.test.local
  sql("delete from restaurants where slug in ('pizza', 'closed-shop'); delete from auth.users where email = 'owner2@test.com'");
  // fixed ids: the app caches which restaurant an address belongs to for a minute
  const r2 = sql("insert into restaurants (id, slug, name) values ('33333333-3333-3333-3333-333333333333', 'pizza', 'Pizza Place') returning id");
  sql(`insert into branches (restaurant_id, name, slug, is_main) values ('${r2}', 'Main', 'main', true)`);
  sql(`insert into settings (restaurant_id, name, is_open, auto_hours, currency, currency_decimals, country, phone_country_code, timezone)
       values ('${r2}', 'Pizza Place', true, false, 'PKR', 0, 'PK', '92', 'Asia/Karachi')`);
  sql("insert into auth.users (id, email, encrypted_password) values ('22222222-2222-2222-2222-222222222222', 'owner2@test.com', 'secret123')");
  sql(`insert into staff (user_id, name, email, role, active, restaurant_id) values ('22222222-2222-2222-2222-222222222222', 'Pizza owner', 'owner2@test.com', 'owner', true, '${r2}')`);
  const cat = sql(`insert into categories (name, sort, restaurant_id) values ('Pizza', 1, '${r2}') returning id`);
  const margherita = sql(`insert into menu_items (category_id, name, price, available, restaurant_id) values ('${cat}', 'Margherita', 1200, true, '${r2}') returning id`);
  const biryani = sql("select id from menu_items where name = 'Chicken Biryani' and restaurant_id = (select id from restaurants where is_default)");
  sql("update settings set is_open = true, auto_hours = false where restaurant_id = (select id from restaurants where is_default)");
  const closed = sql("insert into restaurants (id, slug, name, status) values ('44444444-4444-4444-4444-444444444444', 'closed-shop', 'Closed', 'suspended') returning id");
  sql(`insert into branches (restaurant_id, name, slug, is_main) values ('${closed}', 'Main', 'main', true)`);

  const b = await chromium.launch({ args: ["--host-resolver-rules=MAP *.test.local 127.0.0.1"] });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const c = await ctx.newPage();
  c.on("pageerror", (e) => check(false, "page error: " + e.message));

  // ---- customer pages
  await c.goto(`${BASE}/`);
  let body = await c.textContent("body");
  check(body.includes("Chicken Biryani") && !body.includes("Margherita"), "today's address shows the original restaurant's menu");
  await c.goto(`${PIZZA}/`);
  body = await c.textContent("body");
  check(body.includes("Pizza Place") && body.includes("Margherita") && !body.includes("Chicken Biryani"), "pizza.test.local shows only Pizza Place's menu");
  const ghost = await c.goto(`${GHOST}/`);
  check(ghost.status() === 404, `unknown restaurant address → 404 (${ghost.status()})`);
  const shut = await c.goto(`http://closed-shop.test.local:${port}/`);
  check(shut.status() === 503, `suspended restaurant → not taking orders (${shut.status()})`);

  // ---- ordering on the pizza address
  const post = (items) => c.evaluate(async (items) => {
    const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ customer_name: "Pizza Fan", customer_phone: "03001239876", order_type: "pickup", items }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, items);
  await c.goto(`${PIZZA}/`);
  const ok = await post([{ id: margherita, qty: 2 }]);
  check(ok.status === 200, `order placed at Pizza Place (${ok.status} ${JSON.stringify(ok.body).slice(0, 80)})`);
  check(sql(`select restaurant_id || '|' || order_no || '|' || total::int from orders where id = '${ok.body.id}'`) === `${r2}|1|2400`, "saved to Pizza Place as order #1, Pizza prices");
  const cross = await post([{ id: biryani, qty: 1 }]);
  check(cross.status >= 400, `can't order another restaurant's dish from this address (${cross.status})`);
  const spoof = await (await fetch(`${BASE}/`, { headers: { "x-restaurant-id": r2 } })).text();
  check(spoof.includes("Chicken Biryani") && !spoof.includes("Margherita"), "a faked restaurant header is ignored");

  // order tracking only on its own restaurant's address
  const own = await c.goto(`${PIZZA}/order/${ok.body.id}`);
  check(own.status() === 200 && (await c.textContent("body")).includes("Margherita"), "order page works on its restaurant's address");
  const other = await c.goto(`${BASE}/order/${ok.body.id}`);
  check(other.status() === 404 || !(await c.textContent("body")).includes("Margherita"), "the same order isn't visible on another restaurant's address");

  // ---- staff screens
  const s2 = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  s2.on("pageerror", (e) => check(false, "staff page error: " + e.message));
  await signIn(s2, PIZZA, "owner2@test.com");
  await s2.goto(`${PIZZA}/admin/menu`);
  await s2.waitForTimeout(1500);
  body = await s2.textContent("body");
  check(body.includes("Margherita") && !body.includes("Chicken Biryani"), "Pizza owner's menu screen lists only Pizza dishes");
  await s2.goto(`${PIZZA}/admin`);
  await s2.waitForTimeout(1500);
  body = await s2.textContent("body");
  check(body.includes("Pizza Fan"), "Pizza owner's orders board shows Pizza orders");
  await s2.goto(`${PIZZA}/admin/settings`);
  await s2.waitForTimeout(1500);
  check(await s2.locator("input.input").first().inputValue().catch(() => "") === "Pizza Place", "settings screen shows Pizza Place's settings");

  // counter POS: lands in the staff member's restaurant; refused on another restaurant's address
  await s2.goto(`${PIZZA}/admin/new-order`);
  await s2.waitForSelector("[data-testid=pos]");
  check(!(await s2.isVisible("button[aria-label='Add Chicken Biryani']")), "POS shows only Pizza dishes");
  await s2.click("button[aria-label='Add Margherita']");
  await s2.click("button[role=radio]:has-text('Walk-in')").catch(() => {});
  await s2.fill("#no-phone", "03001110000");
  await s2.fill("#no-name", "Walk-in Pizza");
  await s2.click("button:has-text('Place order')");
  await s2.waitForSelector("[data-testid=new-order-done]", { timeout: 10000 }).catch(() => {});
  check(sql(`select restaurant_id from orders where customer_name = 'Walk-in Pizza'`) === r2, "POS order saved to Pizza Place");
  const viaApi = await s2.evaluate(async ([base, id]) => {
    const r = await fetch(`${base}/api/orders`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "walkin", order_type: "pickup", customer_name: "x", customer_phone: "03001110001", items: [{ id, qty: 1 }] }) });
    return r.status;
  }, [PIZZA, margherita]);
  check(viaApi === 200, "staff order on their own address works via API too");

  const s1 = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signIn(s1, BASE, "owner@test.com");
  await s1.goto(`${BASE}/admin/menu`);
  await s1.waitForTimeout(1500);
  body = await s1.textContent("body");
  check(body.includes("Chicken Biryani") && !body.includes("Margherita"), "original owner's menu screen doesn't list Pizza dishes");
  await s1.goto(`${BASE}/admin`);
  await s1.waitForTimeout(1500);
  check(!(await s1.textContent("body")).includes("Pizza Fan"), "original owner's board doesn't show Pizza orders");

  await b.close();
  sql("delete from restaurants where slug in ('pizza', 'closed-shop'); delete from auth.users where email = 'owner2@test.com'");
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
