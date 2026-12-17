// Reports per branch: Sales 360 for one branch or all together (with a By branch table), day closing per branch,
// order search showing the branch, expenses per branch.
const { chromium } = require("playwright");
const { BASE, sql, check, finish } = require("./lib");

const cleanup = () => {
  sql("delete from day_closings where branch_id in (select id from branches where slug = 'saddar') or note = 'branch-test'");
  sql("delete from orders where customer_name like 'Report %'; delete from expenses where description like 'Report %'");
  sql("delete from branches where slug = 'saddar'");
};

(async () => {
  cleanup();
  const rid = sql("select id from restaurants where is_default");
  const mainB = sql(`select id from branches where restaurant_id = '${rid}' and is_main`);
  const sad = sql(`insert into branches (restaurant_id, name, slug) values ('${rid}', 'Saddar', 'saddar') returning id`);
  const ins = (name, total, branch) => sql(`insert into orders (order_type, customer_name, customer_phone, subtotal, total, status, restaurant_id, branch_id, created_at)
    values ('pickup', '${name}', '+923001110000', ${total}, ${total}, 'completed', '${rid}', '${branch}', now() - interval '10 minutes') returning order_no`);
  ins("Report Main A", 100, mainB);
  ins("Report Main B", 100, mainB);
  const sadNo = ins("Report Saddar", 50, sad);
  const today = sql("select shop_today()");
  sql(`insert into expenses (spent_on, category, description, amount, paid_with, restaurant_id, branch_id) values ('${today}', 'Other', 'Report main expense', 30, 'bank', '${rid}', '${mainB}'), ('${today}', 'Other', 'Report saddar expense', 20, 'bank', '${rid}', '${sad}')`);

  const b = await chromium.launch();
  const o = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  o.on("pageerror", (e) => check(false, "page error: " + e.message));
  o.on("dialog", (d) => d.accept());
  await o.goto(`${BASE}/admin/login`); await o.fill("input[type=email]", "owner@test.com"); await o.fill("input[type=password]", "secret123");
  await o.click("button:has-text('Sign in')"); await o.waitForURL((u) => !u.pathname.endsWith("/login"));
  await o.goto(`${BASE}/admin`);
  await o.waitForSelector("select[aria-label=Branch]");
  // the switcher reloads the page
  const pickBranch = async (v) => {
    if ((await o.inputValue("select[aria-label=Branch]")) === v) return;
    await Promise.all([o.waitForEvent("load"), o.selectOption("select[aria-label=Branch]", v)]);
  };
  await pickBranch("all");

  // ---- Sales 360, all branches
  await o.goto(`${BASE}/admin/sales`);
  await o.waitForSelector("[data-testid=by-branch]", { timeout: 15000 }).catch(() => {});
  check((await o.textContent("[data-testid=sales-branch]")).includes("All branches"), "Sales says it's showing all branches together");
  const table = (await o.textContent("[data-testid=by-branch]").catch(() => "")) || "";
  const mainName = sql(`select name from branches where id = '${mainB}'`);
  check(table.includes(mainName) && table.includes("Saddar"), "By branch table lists each branch");
  const cells = await o.locator("[data-testid=by-branch] tr", { hasText: "Saddar" }).locator("td").allTextContents();
  check(cells[1] === "1" && cells[2].includes("50"), `Saddar: 1 order, 50 (${cells.join(" | ")})`);

  // order search shows the branch
  await o.click("button:has-text('Search orders')");
  await o.fill("#order-search", "Report Saddar");
  await o.waitForTimeout(600);
  check((await o.locator("[data-testid=order-row]").first().textContent()).includes("Saddar"), "order search shows which branch an order is from");

  // ---- Saddar only
  await pickBranch(sad);
  await o.goto(`${BASE}/admin/sales`);
  await o.waitForTimeout(2500);
  check((await o.textContent("[data-testid=sales-branch]")).includes("Saddar"), "Sales shows Saddar's figures");
  check(!(await o.isVisible("[data-testid=by-branch]")), "no By branch table when looking at one branch");
  await o.click("button:has-text('Search orders')");
  await o.fill("#order-search", "Report");
  await o.waitForTimeout(600);
  const rows = await o.locator("[data-testid=order-row]").allTextContents();
  check(rows.length === 1 && rows[0].includes(`#${sadNo}`), `only Saddar's orders in the search (${rows.length})`);

  // ---- day closing per branch
  const closeDay = async () => {
    await o.goto(`${BASE}/admin/sales`);
    await o.click("button:has-text('Day closing')");
    await o.waitForSelector("#cash-counted");
    const exp = await o.evaluate(() => (document.body.innerText.match(/Cash expected in drawer\s*\D*([\d,.]+)/) || [0, "0"])[1].replace(/,/g, ""));
    await o.fill("#cash-counted", exp);
    await o.click("button:has-text('Close the day'), button:has-text('Update closing')");
    await o.waitForTimeout(1200);
    return Number(exp);
  };
  const expSad = await closeDay();
  check(expSad === 50, `Saddar's drawer should hold Saddar's cash only (${expSad})`);
  check(sql(`select count(*) from day_closings where branch_id = '${sad}' and day = '${today}'`) === "1", "Saddar's day closed for Saddar");
  await pickBranch(mainB);
  const expMain = await closeDay();
  check(expMain >= 200 && sql(`select count(*) from day_closings where day = '${today}' and branch_id in ('${sad}', '${mainB}')`) === "2", `main branch closes its own day the same date (${expMain})`);
  await pickBranch("all");
  await o.goto(`${BASE}/admin/sales`);
  await o.click("button:has-text('Day closing')");
  await o.waitForSelector("[data-testid=closing-pick-branch]");
  check(await o.isDisabled("button:has-text('Close the day'), button:has-text('Update closing')"), "All branches: closing needs a branch");

  // ---- expenses per branch
  await pickBranch(sad);
  await o.goto(`${BASE}/admin/expenses`);
  await o.waitForTimeout(1500);
  const body = await o.textContent("body");
  check(body.includes("Report saddar expense") && !body.includes("Report main expense"), "expenses screen shows the chosen branch's expenses");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
