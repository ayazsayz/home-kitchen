// Managing branches in the staff screens: Settings → Branches, per-branch price / sold-out in Menu,
// staff branches, delivery area per branch, stock and purchases per branch.
const { chromium } = require("playwright");
const { BASE, sql, check, finish } = require("./lib");

const cleanup = () => {
  sql("delete from orders where branch_id in (select id from branches where slug = 'clifton')");
  sql("delete from purchase_lines where purchase_id in (select id from purchases where branch_id in (select id from branches where slug = 'clifton'))");
  sql("delete from purchases where branch_id in (select id from branches where slug = 'clifton')");
  sql("delete from stock_moves where branch_id in (select id from branches where slug = 'clifton'); delete from stock_items where name = 'Clifton Oil'");
  sql("update delivery_zones set branch_id = null where branch_id in (select id from branches where slug = 'clifton'); delete from delivery_zones where name = 'Seaview'");
  sql("delete from branches where slug = 'clifton'; delete from auth.users where email = 'cook-clifton@test.com'");
  sql("delete from branch_menu where menu_item_id in (select id from menu_items where name in ('Chicken Biryani', 'Samosa (2 pcs)'))");
};

(async () => {
  cleanup();
  const rid = sql("select id from restaurants where is_default");
  const mainB = sql(`select id from branches where restaurant_id = '${rid}' and is_main`);
  sql(`update menu_items set available = true where restaurant_id = '${rid}'`);

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const o = await ctx.newPage();
  o.on("pageerror", (e) => check(false, "page error: " + e.message));
  o.on("dialog", (d) => d.accept());
  await o.goto(`${BASE}/admin/login`); await o.fill("input[type=email]", "owner@test.com"); await o.fill("input[type=password]", "secret123");
  await o.click("button:has-text('Sign in')"); await o.waitForURL((u) => !u.pathname.endsWith("/login"));

  // ---- Settings → Branches: add Clifton with its own hours
  await o.goto(`${BASE}/admin/settings`);
  await o.click("[data-tab=branches]");
  await o.waitForSelector("[data-testid=branches-settings] [data-testid=branch-row]");
  check((await o.locator("[data-testid=branch-row]").count()) === 1, "Settings → Branches lists the main branch");
  await o.click("button:has-text('+ Add branch')");
  await o.fill("[aria-label='Branch 2 name']", "Clifton");
  await o.fill("[aria-label='Branch 2 address']", "Block 5, Clifton");
  await o.check("[aria-label='Clifton own hours']");
  await o.click("button:has-text('Save branches')");
  await o.waitForSelector("[data-testid=branches-settings] [role=status]:has-text('Saved')");
  const cl = sql(`select id from branches where restaurant_id = '${rid}' and slug = 'clifton'`);
  check(!!cl && sql(`select address || '|' || (hours is not null) from branches where id = '${cl}'`) === "Block 5, Clifton|true", "Clifton saved with address and its own hours");

  // ---- Menu: Clifton price, sold out at main
  await o.goto(`${BASE}/admin/menu`);
  await o.waitForTimeout(1200);
  await o.getByRole("button", { name: /^Chicken Biryani/ }).first().click();
  await o.waitForSelector("[data-testid=branch-prices]");
  await o.fill("[aria-label='Price at Clifton']", "33");
  await o.fill("[aria-label='foodpanda price at Clifton']", "40");
  const mainName = sql(`select name from branches where id = '${mainB}'`);
  await o.check(`[aria-label='Sold out at ${mainName}']`);
  await o.click("form button:text-is('Save')");
  await o.waitForTimeout(1200);
  const biryani = sql(`select id from menu_items where restaurant_id = '${rid}' and name = 'Chicken Biryani'`);
  check(sql(`select price::int || '|' || price_foodpanda::int from branch_menu where branch_id = '${cl}' and menu_item_id = '${biryani}'`) === "33|40", "Clifton price and foodpanda price saved");
  check(sql(`select available from branch_menu where branch_id = '${mainB}' and menu_item_id = '${biryani}'`) === "f", "sold out at the main branch only");
  // reopening shows what was saved
  await o.getByRole("button", { name: /^Chicken Biryani/ }).first().click();
  await o.waitForSelector("[data-testid=branch-prices]");
  check(await o.inputValue("[aria-label='Price at Clifton']") === "33", "editing the dish again shows the branch price");
  await o.uncheck(`[aria-label='Sold out at ${mainName}']`);
  await o.click("form button:text-is('Save')");
  await o.waitForTimeout(1200);
  check(sql(`select count(*) from branch_menu where branch_id = '${mainB}' and menu_item_id = '${biryani}'`) === "0", "nothing kept for a branch that matches the menu again");

  // switch to Clifton: the list's sold-out switch is for Clifton only
  await Promise.all([o.waitForEvent("load"), o.selectOption("select[aria-label=Branch]", cl)]); // the switcher reloads the page
  await o.waitForTimeout(1200);
  check((await o.textContent("body")).includes("· Clifton"), "with Clifton chosen, the menu list shows Clifton's availability");
  await o.click("[aria-label='Samosa (2 pcs) available at Clifton']");
  await o.waitForTimeout(800);
  const samosa = sql(`select id from menu_items where restaurant_id = '${rid}' and name = 'Samosa (2 pcs)'`);
  check(sql(`select available from branch_menu where branch_id = '${cl}' and menu_item_id = '${samosa}'`) === "f" && sql(`select available from menu_items where id = '${samosa}'`) === "t",
    "sold-out switch marks it sold out at Clifton, not on the whole menu");

  // ---- stock in Clifton
  await o.goto(`${BASE}/admin/stock`);
  await o.waitForSelector("[data-testid=stock-branch]");
  check((await o.textContent("[data-testid=stock-branch]")).includes("Clifton"), "stock screen shows Clifton's stock");
  await o.click("button:has-text('+ Add item')");
  await o.fill("#si-name", "Clifton Oil"); await o.fill("#si-unit", "ltr"); await o.fill("#si-qty", "7");
  await o.click("form button:text-is('Save'), [role=dialog] button:text-is('Save')");
  await o.waitForTimeout(1200);
  const oil = sql("select id from stock_items where name = 'Clifton Oil'");
  check(sql(`select qty::int from stock_levels where branch_id = '${cl}' and stock_item_id = '${oil}'`) === "7" && sql(`select count(*) from stock_levels where branch_id = '${mainB}' and stock_item_id = '${oil}'`) === "0",
    "opening stock goes to Clifton only");
  // a purchase while in Clifton is for Clifton
  await o.click("button:has-text('Purchases')");
  await o.click("button:has-text('+ New purchase')");
  await o.selectOption("[aria-label='Item 1']", oil);
  await o.fill("[aria-label='Qty 1']", "3"); await o.fill("[aria-label='Price 1']", "500");
  await o.click("button:has-text('Save purchase')");
  await o.waitForTimeout(1200);
  check(sql(`select count(*) from purchases where branch_id = '${cl}'`) === "1", "purchase made in Clifton belongs to Clifton");

  // all branches: totals, no adjusting
  await Promise.all([o.waitForEvent("load"), o.selectOption("select[aria-label=Branch]", "all")]); // the switcher reloads the page
  await o.goto(`${BASE}/admin/stock`);
  await o.waitForSelector("[data-testid=stock-all-branches]");
  check(!(await o.isVisible("[aria-label='Waste or adjust Clifton Oil']")), "All branches: totals only, adjusting needs a branch");

  // ---- delivery area for Clifton
  await o.goto(`${BASE}/admin/settings`);
  await o.click("[data-tab=delivery]");
  await o.click("button:has-text('+ Add area')");
  const areaRow = o.locator("tr").filter({ has: o.locator("input[placeholder='e.g. Al Nahda']") }).last();
  await areaRow.locator("input[placeholder='e.g. Al Nahda']").fill("Seaview");
  await areaRow.locator("select[aria-label^='Branch for']").selectOption(cl);
  await o.click("button:has-text('Save areas')");
  await o.waitForTimeout(1200);
  check(sql("select branch_id from delivery_zones where name = 'Seaview'") === cl, "delivery area saved for Clifton");

  // ---- staff branches
  await o.evaluate(async () => {
    await fetch("/api/admin/staff", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Clifton Cook", email: "cook-clifton@test.com", password: "secret123", role: "cook" }) });
  });
  await o.goto(`${BASE}/admin/staff`);
  await o.waitForSelector("[aria-label='Branches for Clifton Cook']");
  await o.click("[aria-label='Branches for Clifton Cook']");
  await o.check("[aria-label='Clifton Cook works at Clifton']");
  await o.waitForTimeout(1000);
  check(sql("select branch_ids::text from staff where email = 'cook-clifton@test.com'") === `{${cl}}`, "cook assigned to Clifton");
  const bad = await o.evaluate(async (uid) => (await fetch("/api/admin/staff", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ user_id: uid, branch_ids: ["00000000-0000-0000-0000-000000000000"] }) })).status, sql("select user_id from staff where email = 'cook-clifton@test.com'"));
  check(bad === 400, "can't assign a branch that isn't the restaurant's");
  await o.uncheck("[aria-label='Clifton Cook works at Clifton']");
  await o.waitForTimeout(1000);
  check(sql("select coalesce(branch_ids::text, 'null') from staff where email = 'cook-clifton@test.com'") === "null", "none ticked = all branches");

  // ---- customers see it
  const c = await (await b.newContext()).newPage();
  await c.goto(`${BASE}/`);
  await Promise.all([c.waitForEvent("load"), c.selectOption("#branch", cl)]);
  await c.waitForSelector("[data-testid=branch-picker]");
  check((await c.locator(`[data-testid=dish-grid] li:has-text("Chicken Biryani")`).first().textContent()).includes("33"), "customers at Clifton see Clifton's price");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
