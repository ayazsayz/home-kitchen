// AI paste-to-order (stand-in Claude API from gateway.js): a pasted WhatsApp message fills in the POS — dishes,
// options, deal picks, notes, customer — unknown food is listed, dishes needing a choice open their picker, the
// server drops anything not on the menu, and the plan decides who has AI and how many requests a month.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish } = require("./lib");

const OPTS = JSON.stringify([
  { id: "spice", name: "Spice", required: true, max: 1, choices: [{ id: "mild", name: "Mild", price: 0 }, { id: "hot", name: "Hot", price: 0 }] },
  { id: "extras", name: "Extras", required: false, max: 2, choices: [{ id: "cheese", name: "Cheese", price: 2 }] },
]);
const cleanup = () => {
  sql("delete from orders; delete from ai_usage; delete from menu_items where name in ('Zinger Burger', 'Zinger Meal')");
  sql("update restaurants set plan_id = (select id from plans where code = 'business') where is_default; update plans set max_ai_month = 1000 where code = 'business'");
};

(async () => {
  cleanup();
  const cat = sql("select category_id from menu_items where name = 'Mutton Karahi'");
  sql(`insert into menu_items (name, price, category_id, available, option_groups) values ('Zinger Burger', 20, '${cat}', true, '${OPTS}')`);
  const naan = sql("select id from menu_items where name = 'Garlic Naan'");
  const chai = sql("select id from menu_items where name = 'Karak Chai'");
  const lassi = sql("select id from menu_items where name = 'Mango Lassi'");
  const deal = JSON.stringify({ slots: [{ id: "s1", label: "Naan", qty: 1, item_id: naan }, { id: "s2", label: "Drink", qty: 1, choices: [{ item_id: chai, extra: 0 }, { item_id: lassi, extra: 3 }] }] });
  sql(`insert into menu_items (name, price, category_id, available, deal) values ('Zinger Meal', 30, '${cat}', true, '${deal}')`);

  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.on("pageerror", (e) => check(false, "page error: " + e.message));
  await login(page);
  await page.goto(`${BASE}/admin/new-order`);
  await page.waitForSelector("[data-testid=paste-open]");
  check(true, "POS shows ✨ Paste a customer's message");

  const paste = async (text) => {
    await page.click("[data-testid=paste-open]");
    await page.fill("[aria-label=\"Customer's message\"]", text);
    await page.click("button:has-text('Read the order')");
    await page.waitForSelector("[data-testid=paste-result]");
  };

  // ---- a full WhatsApp message
  await paste("2 zinger burger hot cheese no mayo\n1 zinger meal mango lassi\n1 mutton karahi\n1 pizza margherita\nname: Ali Khan\n0300 1234567\naddress: House 12, Block 5 Gulshan\nasap");
  const lines = await page.locator("[data-testid=paste-line]").allTextContents();
  check(lines.length === 3, `three dishes read (${lines.join(" | ")})`);
  check(lines.some((l) => l.includes("2× Zinger Burger") && l.includes("Hot") && l.includes("Cheese") && l.includes("no mayo")), "quantity, options and the dish note");
  check(lines.some((l) => l.includes("Zinger Meal") && l.includes("Mango Lassi")), "deal with the customer's drink");
  check((await page.textContent("[data-testid=paste-unmatched]")).includes("pizza margherita"), "food not on the menu is listed for staff");
  check((await page.textContent("[data-testid=paste-customer]")).includes("Ali Khan"), "customer details read");
  await page.click("button:has-text('Add to the order')");
  await page.waitForSelector("[data-testid=paste-order]", { state: "detached" });
  check((await page.inputValue("[aria-label=Notes]")).includes("Zinger Burger: no mayo") && (await page.inputValue("[aria-label=Notes]")).includes("ASAP"), "dish notes and message notes go in the order note");
  const panel = await page.textContent("#order-panel");
  check(panel.includes("Zinger Burger") && panel.includes("Zinger Meal") && panel.includes("Mutton Karahi"), "dishes added to the order");
  check(/\b119([.,]0+)?\b/.test(await page.textContent("[data-testid=pos-subtotal]")), `priced from the menu: 2×(20+2) + (30+3) + 42 = 119 (${await page.textContent("[data-testid=pos-subtotal]")})`);
  const phone = await page.inputValue("#no-phone");
  check(phone.replace(/\D/g, "").endsWith("3001234567"), `phone filled (${phone})`);

  // ---- a dish that needs a choice opens its picker
  await page.reload();
  await page.waitForSelector("[data-testid=paste-open]");
  await paste("1 zinger burger");
  check((await page.textContent("[data-testid=paste-line]")).includes("Needs a choice"), "missing required option is flagged");
  await page.click("button:has-text('Add to the order')");
  await page.waitForSelector("[role=dialog] >> text=Spice");
  check(true, "…and its options picker opens");
  await page.check("[role=dialog] input[type=radio] >> nth=0");
  await page.click("[role=dialog] button.btn");
  await page.waitForTimeout(300);
  check((await page.textContent("#order-panel")).includes("Mild"), "picked option added");

  // ---- the server never trusts the model
  const api = (text) => page.evaluate(async (text) => {
    const r = await fetch("/api/admin/ai/parse-order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, text);
  const inj = await api("inject 1 mutton karahi");
  check(inj.status === 200 && !inj.body.lines.some((l) => l.item_id === "not-a-real-dish"), "a dish id not on the menu is dropped");
  check(inj.body.lines.some((l) => l.needs_choice), "a made-up option id isn't accepted (needs a real choice)");
  check(Number(sql("select count(*) from ai_usage where feature = 'parse_order'")) >= 3, "each AI request is logged");
  const aiBase = (require("fs").readFileSync(require("path").join(__dirname, "../../.env.local"), "utf8").match(/^AI_API_BASE=(.+)$/m) || [])[1];
  const calls = await fetch(`${aiBase}/_calls`).then((r) => r.json());
  check(calls.every((c) => c.model === "claude-haiku-5-5"), "uses the fast model");

  // ---- plan and limits
  sql("update restaurants set plan_id = (select id from plans where code = 'basic') where is_default");
  await new Promise((r) => setTimeout(r, 1200));
  const noPlan = await api("1 mutton karahi");
  check(noPlan.status === 403 && noPlan.body.error.includes("plan"), `AI refused without the plan feature (${noPlan.body.error})`);
  await page.reload();
  await page.waitForSelector("#order-panel");
  check(!(await page.isVisible("[data-testid=paste-open]")), "…and the button is hidden");
  sql("update restaurants set plan_id = (select id from plans where code = 'business') where is_default");
  sql("update plans set max_ai_month = (select count(*) from ai_usage) where code = 'business'");
  const limit = await api("1 mutton karahi");
  check(limit.status === 403 && limit.body.error.includes("limit"), `monthly AI limit enforced (${limit.body.error})`);

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
