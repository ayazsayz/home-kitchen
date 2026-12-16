// Platform portal: only platform admins get in; a new restaurant (branch, settings, owner login) is created in one go
// and works straight away at its own address; suspending it stops customer orders.
const { chromium } = require("playwright");
const { BASE, sql, check, finish } = require("./lib");

const port = new URL(BASE).port || "80";
const KEBAB = `http://kebab.test.local:${port}`;

async function signIn(page, base, email, password = "secret123", next = "") {
  await page.goto(`${base}/admin/login${next ? `?next=${next}` : ""}`);
  await page.fill("input[type=email]", email);
  await page.fill("input[type=password]", password);
  await page.click("button:has-text('Sign in')");
  await page.waitForURL((u) => !u.pathname.endsWith("/login"));
}
const cleanup = () => sql("delete from restaurants where slug = 'kebab'; delete from auth.users where email in ('kebab@test.com', 'admin@platform.test')");

(async () => {
  cleanup();
  sql("insert into auth.users (id, email, encrypted_password) values ('55555555-5555-5555-5555-555555555555', 'admin@platform.test', 'secret123')");
  sql("insert into platform_admins (user_id) values ('55555555-5555-5555-5555-555555555555')");

  const b = await chromium.launch({ args: ["--host-resolver-rules=MAP *.test.local 127.0.0.1"] });
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };

  // ---- who gets in
  const anon = await newPage();
  await anon.goto(`${BASE}/platform`);
  check(anon.url().includes("/admin/login") && anon.url().includes("next=/platform"), "signed-out visitors go to the login page");
  const api = await anon.evaluate(async () => (await fetch("/api/platform/restaurants")).status);
  check(api === 403, `platform API refuses signed-out visitors (${api})`);

  const owner = await newPage();
  await signIn(owner, BASE, "owner@test.com");
  await owner.goto(`${BASE}/platform`);
  check(await owner.isVisible("[data-testid=platform-no-access]"), "a restaurant owner isn't let into the platform portal");
  const ownerApi = await owner.evaluate(async () => (await fetch("/api/platform/restaurants", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status);
  check(ownerApi === 403, "…nor can they create restaurants through the API");

  const p = await newPage();
  await signIn(p, BASE, "admin@platform.test", "secret123", "/platform");
  await p.waitForSelector("[data-testid=platform]");
  check(p.url().endsWith("/platform"), "platform admin lands back on the portal after login");
  check((await p.locator("[data-testid=platform-row]").count()) >= 1, "portal lists the existing restaurants");

  // ---- create a restaurant
  await p.click("button:has-text('+ New restaurant')");
  await p.fill("#pf-name", "Kebab House");
  check(await p.inputValue("#pf-slug") === "kebab-house", "web address is suggested from the name");
  await p.fill("#pf-slug", "admin");
  await p.fill("#pf-owner-name", "Kamal");
  await p.fill("#pf-owner-email", "kebab@test.com");
  await p.fill("#pf-owner-password", "secret123");
  await p.click("button:has-text('Create restaurant')");
  await p.waitForSelector("[data-testid=platform-new] [role=alert]");
  check((await p.textContent("[data-testid=platform-new] [role=alert]")).includes("reserved"), "reserved web addresses are refused");
  await p.fill("#pf-slug", "kebab");
  await p.selectOption("#pf-country", "AE");
  await p.fill("#pf-phone", "+971 50 123 4567");
  await p.click("button:has-text('Create restaurant')");
  await p.waitForSelector("[data-testid=platform-created]", { timeout: 10000 });
  check((await p.textContent("[data-testid=platform-created]")).includes("kebab@test.com"), "login details shown to send to the owner");
  const rid = sql("select id from restaurants where slug = 'kebab'");
  check(!!rid && sql(`select status from restaurants where id = '${rid}'`) === "trial", "restaurant created, on trial");
  check(sql(`select count(*) from branches where restaurant_id = '${rid}' and is_main`) === "1", "with a Main branch");
  check(sql(`select name || '|' || currency || '|' || phone_country_code || '|' || timezone from settings where restaurant_id = '${rid}'`) === "Kebab House|AED|971|Asia/Dubai", "settings from the country preset");
  check(sql(`select role from staff where restaurant_id = '${rid}' and email = 'kebab@test.com'`) === "owner", "owner login added as the restaurant's owner");
  check((await p.textContent("[data-testid=platform-list]")).includes("Kebab House"), "new restaurant appears in the list");

  // same address again
  await p.click("button:has-text('+ New restaurant')");
  await p.fill("#pf-name", "Kebab Two");
  await p.fill("#pf-slug", "kebab");
  await p.fill("#pf-owner-name", "X");
  await p.fill("#pf-owner-email", "kebab2@test.com");
  await p.click("button:has-text('Create restaurant')");
  await p.waitForSelector("[data-testid=platform-new] [role=alert]");
  check((await p.textContent("[data-testid=platform-new] [role=alert]")).includes("already used"), "a web address can't be used twice");
  check(sql("select count(*) from auth.users where email = 'kebab2@test.com'") === "0", "nothing half-created when it fails");
  await p.click("button:has-text('Cancel')");

  // ---- the new restaurant works straight away
  const k = await newPage();
  await k.goto(`${KEBAB}/`);
  check((await k.textContent("body")).includes("Kebab House"), "customers see Kebab House at its own address");
  await signIn(k, KEBAB, "kebab@test.com");
  await k.goto(`${KEBAB}/admin/menu`);
  await k.waitForTimeout(1200);
  const menuText = await k.textContent("body");
  check(!menuText.includes("Chicken Biryani"), "the new owner starts with their own (empty) menu");
  await k.click("button:has-text('+ Add dish')");
  await k.locator("form input[required]:not([type=number])").first().fill("Chicken Shawarma");
  await k.fill("#dish-price", "25");
  await k.click("form button:text-is('Save')");
  await k.waitForTimeout(1200);
  check(sql(`select count(*) from menu_items where restaurant_id = '${rid}' and name = 'Chicken Shawarma'`) === "1", "new owner can add a dish to their restaurant");

  // ---- suspend
  await p.selectOption(`select[aria-label='Status of Kebab House']`, "suspended");
  await p.waitForTimeout(500);
  check(sql(`select status from restaurants where id = '${rid}'`) === "suspended", "status changed to suspended from the portal");
  await k.waitForTimeout(1500); // address cache
  const res = await k.goto(`${KEBAB}/`);
  check(res.status() === 503, `suspended restaurant stops taking customer orders (${res.status()})`);
  await p.selectOption(`select[aria-label='Status of Kebab House']`, "active");
  await k.waitForTimeout(1500);
  check((await k.goto(`${KEBAB}/`)).status() === 200, "set back to active: open again");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
