// Ask your business (stand-in Claude API): the owner asks in plain words, the model calls the read-only report tools
// and answers from the restaurant's own orders; follow-ups keep the conversation; phones never reach the model;
// only owners/managers with the plan feature can use it.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish } = require("./lib");

const aiBase = () => (require("fs").readFileSync(require("path").join(__dirname, "../../.env.local"), "utf8").match(/^AI_API_BASE=(.+)$/m) || [])[1];
const cleanup = () => {
  sql("delete from orders; delete from ai_usage");
  sql("update restaurants set plan_id = (select id from plans where code = 'business') where is_default; update plans set max_ai_month = 1000 where code = 'business'");
};

(async () => {
  cleanup();
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.on("pageerror", (e) => check(false, "page error: " + e.message));
  await login(page);

  // two orders today through the normal order API
  const post = (body) => page.evaluate(async (body) => {
    const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return r.status;
  }, body);
  const karahi = sql("select id from menu_items where name = 'Mutton Karahi'");
  const biryani = sql("select id from menu_items where name = 'Chicken Biryani'");
  const s1 = await post({ source: "walkin", order_type: "pickup", customer_name: "Sara Ahmed", customer_phone: "03001112233", items: [{ id: karahi, qty: 3 }] });
  const s2 = await post({ source: "walkin", order_type: "pickup", customer_name: "Bilal", customer_phone: "03004445566", items: [{ id: biryani, qty: 1 }] });
  check(s1 === 200 && s2 === 200, "two orders placed");

  await page.goto(`${BASE}/admin/ask`);
  await page.waitForSelector("[data-testid=ask-suggestions]");
  check(await page.isVisible("nav a:has-text('Ask AI')"), "Ask AI in the menu");
  await page.click("[data-testid=ask-suggestions] button >> nth=1");
  await page.waitForSelector("[data-testid=ask-answer]");
  const ans = await page.textContent("[data-testid=ask-answer]");
  check(ans.includes("Top seller: Mutton Karahi") && ans.includes("3 sold"), `answer from the restaurant's own orders (${ans.slice(0, 80)})`);
  check(await page.isVisible("[data-testid=ask-answer] table >> text=Chicken Biryani"), "tables in the answer are shown as tables");

  await page.fill("[aria-label='Your question']", "And what about drinks?");
  await page.click("button:has-text('Ask')");
  await page.waitForFunction(() => document.querySelectorAll("[data-testid=ask-turn]").length === 2);
  const calls = await fetch(`${aiBase()}/_calls`).then((r) => r.json());
  const asks = calls.filter((c) => (c.tools || []).some((t) => t.name === "sales_by"));
  const lastAsk = asks[asks.length - 2]; // first request of the follow-up question
  check(lastAsk.messages.length >= 3 && JSON.stringify(lastAsk.messages[0]).includes("profit"), "follow-up questions carry the conversation");
  check(asks.every((c) => c.model === "claude-sonnet-5-5"), "uses the smart model");
  check(!JSON.stringify(asks).includes("03001112233") && !JSON.stringify(asks).includes("Ahmed"), "customer phones and surnames never reach the model");
  check(sql("select count(*) from ai_usage where feature = 'ask'") === "2", "one usage row per question (tool rounds included)");

  // who can't
  const anon = await (await b.newContext()).newPage();
  await anon.goto(`${BASE}/admin/login`);
  const st = await anon.evaluate(async () => (await fetch("/api/admin/ai/ask", { method: "POST", headers: { "content-type": "application/json" }, body: '{"question":"sales?"}' })).status);
  check(st === 403, "signed-out visitors can't ask");
  sql("update restaurants set plan_id = (select id from plans where code = 'basic') where is_default");
  await new Promise((r) => setTimeout(r, 1200));
  await page.goto(`${BASE}/admin/ask`);
  await page.waitForSelector("[data-testid=plan-page]");
  check(page.url().includes("need=ai"), "without the plan feature Ask AI opens the Plan page");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
