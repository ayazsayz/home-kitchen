// E2E: foodpanda orders entered by staff — source, order #, foodpanda prices, paid (not cash), commission in Sales.
const { chromium } = require("playwright");
const { BASE, sql, check, finish } = require("./lib");
(async () => {
  sql("delete from orders; delete from expenses; delete from delivery_zones; delete from menu_items where deal is not null; update menu_items set available=true, option_groups='[]', price_foodpanda=null; update settings set is_open=true, foodpanda_commission=0, timezone='Asia/Karachi', currency='PKR', currency_decimals=0, country='PK', phone_country_code='92', loyalty_enabled=false");
  sql("insert into delivery_zones (name, fee, active) values ('DHA', 150, true)");
  const b = await chromium.launch();
  const o = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  o.on("pageerror", (e) => check(false, "page error: " + e.message));
  o.on("dialog", (d) => d.accept());
  await o.goto(`${BASE}/admin/login`); await o.fill("input[type=email]", "owner@test.com"); await o.fill("input[type=password]", "secret123");
  await o.click("button:has-text('Sign in')"); await o.waitForURL((u) => !u.pathname.endsWith("/login"));

  // ---- Settings: commission ----
  await o.goto(`${BASE}/admin/settings#payments`);
  await o.waitForSelector("[data-testid=foodpanda-settings]");
  await o.fill("#fp-commission", "30");
  await o.click("form button:text-is('Save')");
  await o.waitForSelector("form >> text=Saved");
  check(sql("select foodpanda_commission::int from settings") === "30", "commission % saved");

  // ---- Menu: foodpanda price ----
  await o.goto(`${BASE}/admin/menu`);
  await o.click("button:has-text('Chicken Biryani')");
  await o.fill("#dish-fp-price", "35");
  await o.click("button:text-is('Save')");
  await o.waitForTimeout(800);
  check(sql("select price_foodpanda::int from menu_items where name='Chicken Biryani'") === "35", "foodpanda price saved on the dish (menu price 28)");

  // ---- New order: foodpanda, their rider ----
  await o.goto(`${BASE}/admin/new-order`);
  await o.waitForSelector("[data-testid=pos]");
  await o.click("button[aria-label='Add Chicken Biryani']");
  check((await o.textContent("[data-testid=new-order-total]")).includes("28"), "WhatsApp order: menu price");
  await o.click("button[role=radio]:has-text('foodpanda')");
  await o.waitForTimeout(200);
  check((await o.textContent("[data-testid=new-order-total]")).includes("35"), "switching to foodpanda re-prices the order (35)");
  check(await o.isVisible("button[aria-pressed=true]:has-text('foodpanda rider')") && !(await o.isVisible("#no-promo")), "their rider by default, no promo field");
  check((await o.textContent("#order-panel")).includes("Total (paid by foodpanda)"), "total says paid by foodpanda");
  await o.click("button[aria-label='Add Mango Lassi']");
  check(await o.evaluate(() => !document.querySelector("#no-fp-ref").checkValidity()), "needs the foodpanda order number (required field)");
  await o.fill("#no-fp-ref", "x7kq-3p2d");
  await o.click("button:has-text('Place order')");
  await o.waitForSelector("[data-testid=new-order-done]");
  const row = sql("select source||'|'||external_ref||'|'||payment_method||'|'||payment_status||'|'||order_type||'|'||delivery_fee::int||'|'||total::int||'|'||customer_phone||'|'||customer_name from orders");
  check(row === "foodpanda|x7kq-3p2d|foodpanda|paid|pickup|0|44||foodpanda customer", `saved: ${row}`);
  check(!(await o.isVisible("text=Send confirmation")), "no WhatsApp confirmation for foodpanda");
  // same number again → warning
  await o.click("button:has-text('+ Another order')");
  await o.click("button[role=radio]:has-text('foodpanda')");
  await o.click("button[aria-label='Add Mango Lassi']");
  await o.fill("#no-fp-ref", "#x7kq-3p2d");
  await o.click("button:has-text('Place order')");
  await o.waitForSelector("p[role=alert]", { timeout: 8000 }).catch(() => {});
  const dupMsg = (await o.textContent("p[role=alert]").catch(() => "")) || "";
  check(dupMsg.includes("already in"), `same foodpanda number twice is caught (${dupMsg})`);
  // own rider delivery
  await o.fill("#no-fp-ref", "abcd-1234");
  await o.click("button:has-text('Our rider')");
  check(!(await o.isVisible("#no-zone")), "own rider: no area / fee");
  await o.fill("#no-phone", "03001234567"); await o.fill("#no-name", "Ali");
  await o.fill("#no-address", "DHA Phase 6");
  await o.click("button:has-text('Place order')");
  await o.waitForSelector("[data-testid=new-order-done]");
  check(sql("select order_type||'|'||delivery_fee::int||'|'||payment_status||'|'||customer_phone from orders where external_ref='abcd-1234'") === "delivery|0|paid|+923001234567", "own-rider foodpanda order: delivery, no fee, paid");
  // normal order still needs a phone and charges cash
  await o.click("button:has-text('+ Another order')");
  await o.click("button[aria-label='Add Chicken Biryani']");
  await o.click("button[role=radio]:has-text('Walk-in')");
  await o.fill("#no-phone", "03007654321"); await o.fill("#no-name", "Sara");
  await o.click("button:has-text('Place order')");
  await o.waitForSelector("[data-testid=new-order-done]");
  check(sql("select source||'|'||payment_status||'|'||total::int from orders where customer_name='Sara'") === "walkin|unpaid|28", "walk-in order unchanged (cash, menu price)");

  // ---- Orders screen ----
  await o.goto(`${BASE}/admin`);
  await o.waitForSelector("text=foodpanda customer");
  const badge = await o.textContent("[data-testid=source-badge]:has-text('foodpanda #x7kq-3p2d')");
  check(badge.includes("their rider") && badge.includes("paid"), `badge: ${badge.trim()}`);
  check(await o.isVisible("text=Sara"), "board shows all orders");

  // ---- Sales ----
  sql("update orders set status='completed'");
  sql("insert into expenses (spent_on, category, description, amount, paid_with) values ((now() at time zone 'Asia/Karachi')::date, 'Gas', 'x', 10, 'cash')");
  await o.goto(`${BASE}/admin/sales`);
  await o.waitForSelector("[data-testid=sales-overview]");
  const stat = async (l) => (await o.locator(`.card:has(> div:text-is('${l}')) >> div.font-bold`).first().textContent()).trim();
  // net = 44 (fp) + 9 (fp own rider lassi) + 28 (walk-in) = 81 ; foodpanda = 53 ; commission 30% = 15.9 → 16
  check((await stat("Net sales")) === "Rs 81" && (await stat("foodpanda")) === "Rs 53" && (await stat("Cash")) === "Rs 28" && (await stat("Card")) === "Rs 0", "cash 28, foodpanda 53 (not card or cash)");
  check((await o.textContent("[data-testid=fp-commission]")).includes("30%") && (await stat("Profit")) === "Rs 55", `profit = 81 − 10 expenses − 15.9 commission (${await stat("Profit")})`);
  check((await o.textContent("[data-testid=by-channel]")).includes("foodpanda: 2"), "foodpanda channel");
  check((await o.textContent("[data-testid=payments]")).includes("foodpanda: 2"), "foodpanda payment");
  await o.click("nav[aria-label='Sales sections'] button:has-text('Day closing')");
  await o.waitForSelector("[data-testid=closing-summary]");
  const cs = await o.textContent("[data-testid=closing-summary]");
  check(cs.includes("foodpanda (paid by foodpanda)Rs 53") && cs.includes("Cash expected in drawerRs 18"), "closing: drawer = 28 cash − 10 expense; foodpanda separate");
  await o.click("nav[aria-label='Sales sections'] button:has-text('Search orders')");
  await o.fill("#order-search", "x7kq");
  check((await o.textContent("[data-testid=found-count]")) === "1", "search by foodpanda order number");

  // ---- Customers: no blank customer ----
  await o.goto(`${BASE}/admin/customers`);
  await o.waitForTimeout(1500);
  check(!(await o.isVisible("text=foodpanda customer")), "orders without a number aren't listed as a customer");

  await b.close();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
