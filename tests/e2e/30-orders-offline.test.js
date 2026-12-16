// E2E: counter POS (deal + dish, foodpanda), offline orders (save on device, upload once), double-send guard,
// and a customer order mixing a deal with a normal dish.
const { chromium } = require("playwright");
const { BASE, sql, check, finish } = require("./lib");
(async () => {
  // a combo deal on the sample menu: 2× Chicken Biryani + 1 drink of the customer's choice
  sql("delete from order_items where menu_item_id in (select id from menu_items where name='Test Combo'); delete from menu_items where name='Test Combo'");
  sql(`insert into menu_items (category_id, name, price, available, deal) select category_id, 'Test Combo', 60, true,
    jsonb_build_object('slots', jsonb_build_array(
      jsonb_build_object('id','s1','label','','qty',2,'item_id',(select id from menu_items where name='Chicken Biryani')),
      jsonb_build_object('id','s2','label','Drink','qty',1,'item_id',null,'choices',jsonb_build_array(
        jsonb_build_object('item_id',(select id from menu_items where name='Karak Chai'),'extra',0),
        jsonb_build_object('item_id',(select id from menu_items where name='Mango Lassi'),'extra',2)))))
    from menu_items where name='Chicken Biryani'`);
  sql("update menu_items set available=true; update settings set is_open=true, loyalty_enabled=false");
  if (sql("select count(*) from delivery_zones") === "0") sql("insert into delivery_zones (name, fee, active) values ('DHA', 150, true)");
  sql("delete from orders where customer_name in ('Sync Test','Offline Test','Web Test')");
  const before = Number(sql("select count(*) from orders"));
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const o = await ctx.newPage();
  o.on("pageerror", (e) => check(false, "page error: " + e.message));
  await o.goto(`${BASE}/admin/login`); await o.fill("input[type=email]", "owner@test.com"); await o.fill("input[type=password]", "secret123");
  await o.click("button:has-text('Sign in')"); await o.waitForURL((u) => !u.pathname.endsWith("/login"));

  // 1. POS online: deal + normal dish
  await o.goto(`${BASE}/admin/new-order`); await o.waitForSelector("[data-testid=pos]");
  await o.click("button[aria-label='Add Test Combo']"); await o.waitForSelector("[data-testid=deal-sheet]");
  await o.click("[data-testid=deal-sheet] button.btn");
  await o.click("button[aria-label='Add Samosa (2 pcs)']");
  await o.click("button[role=radio]:has-text('Walk-in')").catch(() => {});
  await o.fill("#no-phone", "03001112233"); await o.fill("#no-name", "Sync Test");
  await o.click("button:has-text('Place order')");
  await o.waitForSelector("[data-testid=new-order-done]", { timeout: 10000 }).catch(() => {});
  check(await o.isVisible("[data-testid=new-order-done]"), "POS online order with deal + dish placed");
  const ref = sql("select client_ref from orders where customer_name='Sync Test' order by created_at desc limit 1");
  check(/^[0-9a-f-]{36}$/.test(ref), `order saved with client_ref (${ref})`);

  // 2. double-send guard: same client_ref again returns the same order
  const ids = Object.fromEntries(sql("select name||'='||id from menu_items").split("\n").map((l) => l.split("=")));
  const dup = await o.evaluate(async ([ref, fid]) => {
    const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "walkin", order_type: "pickup", customer_name: "Sync Test", customer_phone: "03001112233", items: [{ id: fid, qty: 1 }], client_ref: ref }) });
    return r.json();
  }, [ref, ids["Samosa (2 pcs)"]]);
  check(dup.duplicate === true, "re-sent order is not saved twice");

  // 3. offline: save on device, upload when back online
  await o.click("button:has-text('+ Another order')").catch(async () => o.goto(`${BASE}/admin/new-order`));
  await o.waitForSelector("[data-testid=pos]");
  await ctx.setOffline(true);
  await o.waitForTimeout(500);
  check(await o.isVisible("[data-testid=offline-hint]"), "offline hint shows when internet drops");
  await o.click("button[aria-label='Add Chicken Biryani']");
  await o.click("button[aria-label='Add Samosa (2 pcs)']");
  await o.click("button[role=radio]:has-text('Walk-in')").catch(() => {});
  await o.fill("#no-phone", "03001112244"); await o.fill("#no-name", "Offline Test");
  await o.click("button:has-text('Save order (offline)')");
  await o.waitForSelector("[data-testid=new-order-offline]", { timeout: 5000 }).catch(() => {});
  check(await o.isVisible("[data-testid=new-order-offline]"), "order saved offline on the device");
  check(sql("select count(*) from orders where customer_name='Offline Test'") === "0", "not in the database while offline");
  await ctx.setOffline(false);
  let up = "0";
  for (let i = 0; i < 30 && up === "0"; i++) { await o.waitForTimeout(1000); up = sql("select count(*) from orders where customer_name='Offline Test'"); }
  check(up === "1", "offline order uploaded once internet is back");

  // 4. foodpanda at the counter
  await o.goto(`${BASE}/admin/new-order`); await o.waitForSelector("[data-testid=pos]");
  await o.click("button[role=radio]:has-text('foodpanda')");
  await o.click("button[aria-label='Add Mutton Karahi']");
  await o.fill("#no-fp-ref", "sync-" + Date.now() % 100000);
  await o.click("button:has-text('Place order')");
  await o.waitForSelector("[data-testid=new-order-done]", { timeout: 10000 }).catch(() => {});
  check(sql("select source||'|'||payment_status from orders order by created_at desc limit 1") === "foodpanda|paid", "foodpanda order saved as paid by foodpanda");

  // 5. customer website: deal + normal dish (the earlier 500)
  const dl = sql("select deal from menu_items where name='Test Combo'");
  const deal = JSON.parse(dl); const slot = deal.slots.find((s) => s.choices);
  const choiceIds = slot ? [...Array(slot.qty)].map((_, n) => `${slot.id}.${n}:${slot.choices[0].item_id}`) : [];
  const zone = sql("select id from delivery_zones limit 1");
  const r = await o.evaluate(async (body) => { const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return r.status; },
    { customer_name: "Web Test", customer_phone: "03001234567", order_type: "delivery", zone_id: zone || undefined, address: "House 1", items: [{ id: ids["Test Combo"], qty: 1, choiceIds }, { id: ids["Daal Chawal"], qty: 1 }] });
  check(r === 200, `customer order with deal + burger (${r})`);

  check(Number(sql("select count(*) from orders")) - before === 4, "4 orders in total (no duplicates)");
  await b.close();
  sql("delete from order_items where menu_item_id in (select id from menu_items where name='Test Combo'); delete from menu_items where name='Test Combo'");
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
