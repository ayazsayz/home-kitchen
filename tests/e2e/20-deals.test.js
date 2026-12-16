// E2E: combo deals — admin deal maker, customer strip + drink choice, server price/validation, POS, stock, sold-out, sales.
const { chromium } = require("playwright");
const { BASE, sql, check, finish } = require("./lib");
(async () => {
  sql("delete from orders; delete from stock_moves; delete from recipe_lines; delete from menu_items where deal is not null; delete from stock_items; update menu_items set available=true, option_groups='[]', price_foodpanda=null, cost=null; update settings set is_open=true, foodpanda_commission=0, timezone='Asia/Karachi', currency='PKR', currency_decimals=0, loyalty_enabled=false");
  sql("insert into stock_items (name, unit, qty) values ('Rice','kg',10),('Tea','pcs',50)");
  sql("insert into recipe_lines (menu_item_id, stock_item_id, qty) select m.id, s.id, 0.2 from menu_items m, stock_items s where m.name='Chicken Biryani' and s.name='Rice'");
  sql("insert into recipe_lines (menu_item_id, stock_item_id, qty) select m.id, s.id, 1 from menu_items m, stock_items s where m.name='Karak Chai' and s.name='Tea'");
  const b = await chromium.launch();
  const o = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  o.on("pageerror", (e) => check(false, "page error: " + e.message));
  o.on("dialog", (d) => d.accept());
  await o.goto(`${BASE}/admin/login`); await o.fill("input[type=email]", "owner@test.com"); await o.fill("input[type=password]", "secret123");
  await o.click("button:has-text('Sign in')"); await o.waitForURL((u) => !u.pathname.endsWith("/login"));

  // ---- Admin: build "Biryani Combo" = 2× Chicken Biryani + 1× Samosa + 2 drinks (Chai / Lassi +2), Rs 60 ----
  await o.goto(`${BASE}/admin/menu`);
  await o.click("button:has-text('+ Add deal')");
  await o.waitForSelector("[data-testid=deal-editor]");
  await o.fill("form input[required]:not([type=number])", "Biryani Combo");
  await o.fill("#dish-price", "60");
  await o.click("form button:text-is('Save')");
  await o.waitForTimeout(300);
  check((await o.textContent("form")).includes("Add the dishes in the deal"), "empty deal can't be saved");
  await o.click("[data-testid=deal-editor] button:has-text('+ Add dish')");
  await o.fill("[aria-label='Quantity 1']", "2");
  await o.selectOption("[aria-label='Dish 1']", { label: "Chicken Biryani — Rs 28" }).catch(async () => {
    const v = await o.$eval("[aria-label='Dish 1']", (s) => [...s.options].find((x) => x.text.startsWith("Chicken Biryani")).value);
    await o.selectOption("[aria-label='Dish 1']", v);
  });
  await o.click("[data-testid=deal-editor] button:has-text('+ Add dish')");
  const v2 = await o.$eval("[aria-label='Dish 2']", (s) => [...s.options].find((x) => x.text.startsWith("Samosa")).value);
  await o.selectOption("[aria-label='Dish 2']", v2);
  await o.click("button:has-text('+ Add a choice')");
  await o.fill("[aria-label='Quantity 3']", "2");
  await o.check("[aria-label='Drink: Karak Chai']");
  await o.check("[aria-label='Drink: Mango Lassi']");
  await o.fill("[aria-label='Extra for Mango Lassi']", "2");
  const val = await o.textContent("[data-testid=deal-value]");
  check(val.includes("68") && val.includes("save") && val.includes("8"), `editor shows value & saving: ${val.slice(0, 80)}`);
  await o.click("form button:text-is('Save')");
  await o.waitForTimeout(1000);
  const deal = JSON.parse(sql("select deal from menu_items where name='Biryani Combo'") || "null");
  check(deal && deal.slots.length === 3 && deal.slots[2].choices.length === 2 && deal.slots[2].choices.find((c) => c.extra === 2), "deal saved with slots & drink choices");
  check((await o.textContent("body")).includes("Deal ·"), "menu list shows a Deal badge");
  const dealId = sql("select id from menu_items where name='Biryani Combo'");
  const ids = Object.fromEntries(sql("select name||'='||id from menu_items").split("\n").map((l) => l.split("=")));
  const drinkSlot = deal.slots[2].id;

  // ---- Customer: deals strip + sheet ----
  const c = await (await b.newContext({ viewport: { width: 400, height: 850 } })).newPage();
  c.on("pageerror", (e) => check(false, "customer page error: " + e.message));
  await c.goto(`${BASE}/`);
  await c.waitForSelector("[data-testid=deals] [data-testid=deal-card]");
  const card = await c.textContent("[data-testid=deal-card]");
  check(card.includes("Biryani Combo") && card.includes("60"), "deal shown in Deals strip with price");
  await c.click("[data-testid=deal-card] button[aria-label='Biryani Combo']");
  await c.waitForSelector("[data-testid=deal-sheet]");
  const inside = await c.textContent("[data-testid=deal-inside]");
  check(inside.includes("2×") && inside.includes("Chicken Biryani") && inside.includes("Samosa"), `what's inside listed: ${inside}`);
  check((await c.locator("[data-testid=deal-sheet] button[aria-pressed=true]").count()) === 2, "first drink pre-selected for each pick");
  const fs = c.locator("[data-testid=deal-sheet] fieldset");
  check((await fs.count()) === 2, "two drink pickers (Drink 1, Drink 2)");
  await fs.nth(0).locator("button:has-text('Karak Chai')").click();
  await fs.nth(1).locator("button:has-text('Mango Lassi')").click();
  const addTxt = await c.textContent("[data-testid=deal-sheet] button.btn");
  check(addTxt.includes("62"), `price includes lassi upgrade: ${addTxt}`);
  await c.click("[data-testid=deal-sheet] button.btn");
  await c.waitForTimeout(300);
  const cart = await c.evaluate(() => JSON.parse(localStorage.getItem("hk_cart_v2") || "[]"));
  check(cart.length === 1 && cart[0].choiceIds?.length === 2, `cart line has drink picks ${JSON.stringify(cart[0]?.choiceIds)}`);

  // ---- Server: place that order via API ----
  const post = (items, extra = {}) => c.evaluate(async ([items, extra]) => {
    const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ customer_name: "Ali", customer_phone: "03001234567", order_type: "pickup", items, ...extra }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, [items, extra]);
  const r1 = await post([{ id: dealId, qty: cart[0].qty, choiceIds: cart[0].choiceIds }]);
  check(r1.status === 200 || r1.status === 201, `order accepted (${r1.status} ${JSON.stringify(r1.body).slice(0, 120)})`);
  const oi = sql("select unit_price::int||'|'||line_total::int||'|'||deal_items::text from order_items oi join menu_items m on m.id=oi.menu_item_id where m.name='Biryani Combo'");
  check(oi.startsWith("62|62|"), `server price 60 + 2 upgrade: ${oi.slice(0, 8)}`);
  const parts = JSON.parse(oi.split("|").slice(2).join("|"));
  const q = (n) => parts.filter((p) => p.name === n).reduce((a, p) => a + p.qty, 0);
  check(q("Chicken Biryani") === 2 && q("Samosa (2 pcs)") === 1 && q("Karak Chai") === 1 && q("Mango Lassi") === 1, `deal_items stored: ${JSON.stringify(parts)}`);
  const opts = sql("select options::text from order_items where menu_item_id='" + dealId + "'");
  check(opts.includes("In the deal") && opts.includes("2× Chicken Biryani"), "options list what's inside (ticket/board)");
  // deal + a normal dish in one order (all rows must carry deal_items)
  const mixed = await post([{ id: dealId, qty: 1, choiceIds: cart[0].choiceIds }, { id: ids["Mutton Karahi"], qty: 1 }]);
  check(mixed.status === 200, `deal + normal dish in one order (${mixed.status} ${JSON.stringify(mixed.body).slice(0, 100)})`);
  sql("delete from orders where id='" + mixed.body.id + "'");
  // validation
  const bad1 = await post([{ id: dealId, qty: 1, choiceIds: [] }]);
  check(bad1.status === 400, `missing drink pick rejected (${bad1.body.error})`);
  const bad2 = await post([{ id: dealId, qty: 1, choiceIds: [`${drinkSlot}.0:${ids["Mutton Karahi"]}`, `${drinkSlot}.1:${ids["Karak Chai"]}`] }]);
  check(bad2.status === 400, `dish not offered in the choice rejected (${bad2.body.error})`);

  // ---- Stock: completing deducts the dishes inside ----
  const orderId = sql("select id from orders limit 1");
  sql(`update orders set status='completed' where id='${orderId}'`);
  const rice = sql("select qty::numeric(10,2) from stock_items where name='Rice'"), tea = sql("select qty::int from stock_items where name='Tea'");
  check(rice === "9.60" && tea === "49", `stock: rice 10→${rice} (2×0.2), tea 50→${tea}`);

  // ---- Kitchen ticket lines ----
  await o.goto(`${BASE}/admin/orders`);
  // ---- Sales: dishes in deals ----
  await o.goto(`${BASE}/admin/sales`);
  await o.waitForTimeout(1500);
  const salesTxt = await o.textContent("body");
  check(salesTxt.includes("In deals"), "Sales best-sellers show 'In deals' column");

  // ---- POS: deal tile opens sheet, adds at 60 ----
  await o.goto(`${BASE}/admin/new-order`);
  await o.waitForSelector("[data-testid=pos]");
  await o.click("button[aria-label='Add Biryani Combo']");
  await o.waitForSelector("[data-testid=deal-sheet]");
  const pfs = o.locator("[data-testid=deal-sheet] fieldset");
  await pfs.nth(0).locator("button:has-text('Karak Chai')").click();
  await pfs.nth(1).locator("button:has-text('Karak Chai')").click();
  await o.click("[data-testid=deal-sheet] button.btn");
  check((await o.textContent("[data-testid=new-order-total]")).includes("60"), "POS total 60 with two chai");
  check((await o.textContent("#order-panel")).includes("Chicken Biryani"), "POS line shows what's inside");
  await o.fill("#no-phone", "03007654321"); await o.fill("#no-name", "Walk in");
  await o.click("button[role=radio]:has-text('Walk-in')").catch(() => {});
  await o.click("button:has-text('Place order')");
  await o.waitForSelector("[data-testid=new-order-done]", { timeout: 8000 }).catch(() => {});
  check(sql("select count(*) from order_items where menu_item_id='" + dealId + "'") === "2", "POS deal order saved");

  // ---- Sold out: a dish inside is unavailable → deal unavailable ----
  sql("update menu_items set available=false where name='Samosa (2 pcs)'");
  await c.goto(`${BASE}/`);
  await c.waitForTimeout(800);
  const strip = (await c.textContent("[data-testid=deals]").catch(() => "")) || "";
  check(!strip.includes("Biryani Combo") || /sold out/i.test(strip), "deal sold out when Samosa is out");
  const bad3 = await post([{ id: dealId, qty: 1, choiceIds: cart[0].choiceIds }]);
  check(bad3.status === 400, `server refuses sold-out deal (${bad3.body.error})`);
  sql("update menu_items set available=true");

  await b.close();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
