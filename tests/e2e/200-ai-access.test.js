// The platform decides each restaurant's AI: "as plan", "on" (even when the plan has no AI) or "off" (even when it
// does), plus a monthly limit just for that restaurant. Set from the portal; logged; the staff menu follows it.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish, PLATFORM, HOSTS, platformLogin } = require("./lib");

const ADMIN = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const cleanup = () => {
  sql(`delete from ai_usage; delete from platform_audit; delete from auth.users where id = '${ADMIN}'`);
  sql("update restaurants set ai_access = 'plan', ai_limit = null, plan_id = (select id from plans where code = 'business') where is_default");
};

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${ADMIN}', 'ai@platform.test', 'secret123')`);
  sql(`insert into platform_admins (user_id, email, role) values ('${ADMIN}', 'ai@platform.test', 'super_admin')`);
  const b = await chromium.launch({ args: HOSTS });
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    return p;
  };
  const name = sql("select name from restaurants where is_default");
  const a = await newPage();
  await platformLogin(a, "ai@platform.test");
  check(!(await a.isVisible("[data-testid=ai-not-ready]")), "portal knows AI is set up on the server");
  const o = await newPage();
  await login(o);
  const parse = () => o.evaluate(async () => {
    const r = await fetch("/api/admin/ai/parse-order", { method: "POST", headers: { "content-type": "application/json" }, body: '{"text":"1 mutton karahi"}' });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  });
  const wait = () => new Promise((r) => setTimeout(r, 1200)); // middleware caches the restaurant for a second

  // ---- off, although the plan (Business) has AI
  await a.selectOption(`select[aria-label='AI for ${name}']`, "off");
  await a.waitForTimeout(600);
  check(sql("select ai_access from restaurants where is_default") === "off", "portal switches AI off for the restaurant");
  await wait();
  const off = await parse();
  check(off.status === 403 && off.body.error.includes("switched off"), `AI refused (${off.body.error})`);
  await o.goto(`${BASE}/admin`);
  check(await o.isVisible("nav a:has-text('Ask AI 🔒')"), "staff menu shows Ask AI locked");
  check(sql("select details->'ai_access'->>'to' from platform_audit where action = 'restaurant_update' order by id desc limit 1") === "off", "change is in the audit log");

  // ---- on, although the plan (Basic) has no AI
  sql("update restaurants set plan_id = (select id from plans where code = 'basic') where is_default");
  await a.reload();
  await a.selectOption(`select[aria-label='AI for ${name}']`, "on");
  await a.waitForTimeout(600);
  await wait();
  check((await parse()).status === 200, "AI works on a plan without AI when the platform switches it on");
  await o.goto(`${BASE}/admin`);
  check(await o.isVisible("nav a:has-text('Ask AI')") && !(await o.isVisible("nav a:has-text('Ask AI 🔒')")), "…and Ask AI is unlocked");

  // ---- this restaurant's own monthly limit
  await a.reload();
  await a.fill(`input[aria-label='AI limit for ${name}']`, "1");
  await a.press(`input[aria-label='AI limit for ${name}']`, "Tab");
  await a.waitForTimeout(600);
  check(sql("select ai_limit from restaurants where is_default") === "1", "portal sets a monthly AI limit for the restaurant");
  const over = await parse();
  check(over.status === 403 && over.body.error.includes("(1 requests)"), `the restaurant's own limit is used (${over.body.error})`);
  await a.reload();
  check((await a.textContent("[data-testid=platform-row]:has-text('" + name + "') [data-testid=ai-cell]")).includes("1/1"), "portal shows AI requests this month against the limit");

  // ---- as plan again
  await a.selectOption(`select[aria-label='AI for ${name}']`, "plan");
  await a.waitForTimeout(600);
  await wait();
  const plan = await parse();
  check(plan.status === 403 && plan.body.error.includes("plan"), "back to 'as plan': Basic has no AI");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
