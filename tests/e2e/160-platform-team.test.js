// Platform team: the first super admin comes from PLATFORM_SUPER_ADMINS; super admins add people with roles
// (new or existing logins, never restaurant staff), change roles, switch people off and set new passwords;
// each role only sees and does what it may; you can't lock yourself out.
const { chromium } = require("playwright");
const { sql, check, finish, PLATFORM, HOSTS, platformLogin } = require("./lib");

const BOSS = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const HELPER = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbc";
const cleanup = () => {
  sql("delete from staff where support_until is not null; delete from platform_audit");
  sql("delete from auth.users where email in ('boss@platform.test', 'cash@team.test', 'helper@team.test')");
};

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${BOSS}', 'boss@platform.test', 'secret123'), ('${HELPER}', 'helper@team.test', 'secret123')`);
  const b = await chromium.launch({ args: HOSTS });
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };
  const api = (page, url, method = "GET", body) => page.evaluate(async ([url, method, body]) => {
    const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, [url, method, body]);

  // ---- first super admin, no SQL needed
  const boss = await newPage();
  await platformLogin(boss, "boss@platform.test");
  await boss.waitForSelector("[data-testid=platform]");
  check(sql(`select role || '|' || active from platform_admins where user_id = '${BOSS}'`) === "super_admin|true", "PLATFORM_SUPER_ADMINS makes the first super admin on first sign-in");
  check((await boss.textContent("[data-testid=my-role]")) === "Super admin", "portal shows your role");

  // ---- add people
  await boss.click("[data-testid=tab-team]");
  await boss.click("button:has-text('+ Add person')");
  await boss.fill("#tm-email", "cash@team.test");
  await boss.fill("#tm-name", "Cash Desk");
  await boss.selectOption("#tm-role", "billing");
  const pw = await boss.inputValue("#tm-password");
  await boss.click("button:has-text('Add to team')");
  await boss.waitForSelector("[data-testid=team-msg]");
  check((await boss.textContent("[data-testid=team-msg]")).includes(pw), "new person added; the password is shown once to pass on");
  check(sql("select role from platform_admins where email = 'cash@team.test'") === "billing", "…with the chosen role");
  const ownerTry = await api(boss, "/api/platform/team", "POST", { email: "owner@test.com", role: "viewer" });
  check(ownerTry.status === 409 && ownerTry.body.error.includes("restaurant staff"), "a restaurant staff login can't join the platform team");
  const existing = await api(boss, "/api/platform/team", "POST", { email: "helper@team.test", name: "Helper", role: "support" });
  check(existing.status === 200 && sql(`select role from platform_admins where user_id = '${HELPER}'`) === "support", "an existing login (not staff) joins without a new password");
  check((await api(boss, "/api/platform/team", "POST", { email: "helper@team.test", role: "viewer" })).body.error === "Already on the team", "…and only once");
  check(sql("select count(*) from platform_audit where action = 'team_invite'") === "2", "adding people is in the audit log");

  // ---- billing role: billing only
  const cash = await newPage();
  await platformLogin(cash, "cash@team.test", pw);
  check((await cash.textContent("[data-testid=my-role]")) === "Billing", "billing person signs in with the password");
  check(!(await cash.isVisible("[data-testid=tab-team]")), "…no Team tab");
  check(!(await cash.isVisible("button:has-text('+ New restaurant')")), "…can't add restaurants");
  check(!(await cash.isVisible("button:has-text('Log in')")), "…no support logins");
  check(await cash.isDisabled("[data-testid=platform-row] select >> nth=0"), "…restaurant status is read-only");
  await cash.click("[data-testid=tab-billing]");
  check(await cash.isVisible("button:has-text('Run billing now')"), "…but runs billing");
  check((await api(cash, "/api/platform/billing/run", "POST")).status === 200, "billing API allowed");
  check((await api(cash, "/api/platform/plans", "POST", { code: "x", name: "x" })).status === 403, "plans API refused");
  check((await api(cash, "/api/platform/restaurants", "POST", {})).status === 403, "creating restaurants refused");
  check((await api(cash, "/api/platform/team")).status === 403, "team API refused");
  const rid = sql("select id from restaurants where is_default");
  check((await api(cash, "/api/platform/support", "POST", { restaurant_id: rid, reason: "Nope" })).status === 403, "support login refused");

  // ---- support role
  const helper = await newPage();
  await platformLogin(helper, "helper@team.test");
  check((await api(helper, "/api/platform/support", "POST", { restaurant_id: rid, reason: "Helping out" })).status === 200, "support person can start a support login");
  check((await api(helper, "/api/platform/billing/run", "POST")).status === 403, "…but not billing");

  // ---- role change and switching off
  await boss.reload();
  await boss.click("[data-testid=tab-team]");
  await boss.selectOption("select[aria-label='Role of cash@team.test']", "viewer");
  await boss.waitForTimeout(600);
  check((await api(cash, "/api/platform/billing/run", "POST")).status === 403, "changed to viewer: billing refused straight away");
  await boss.click("[data-testid=team-row]:has-text('helper@team.test') button:has-text('Switch off')");
  await boss.waitForTimeout(800);
  check((await api(helper, "/api/platform/me")).body.platform === false, "switched off: no longer a platform user");
  check(sql(`select count(*) from staff where user_id = '${HELPER}'`) === "0", "…and their running support login is ended");
  await helper.goto(`${PLATFORM}/platform`);
  check(await helper.isVisible("[data-testid=platform-no-access]"), "…the portal shows No access");

  // ---- new password
  const np = await api(boss, `/api/platform/team/${sql("select user_id from platform_admins where email = 'cash@team.test'")}`, "PATCH", { password: "fresh-pass-99" });
  check(np.status === 200, "super admin sets a new password");
  const again = await newPage();
  await platformLogin(again, "cash@team.test", "fresh-pass-99");
  check(again.url().endsWith("/platform"), "…which works");

  // ---- can't lock yourself out
  check((await api(boss, `/api/platform/team/${BOSS}`, "PATCH", { active: false })).body.error === "You can't switch yourself off", "can't switch yourself off");
  check((await api(boss, `/api/platform/team/${BOSS}`, "PATCH", { role: "viewer" })).body.error === "You can't change your own role", "can't change your own role");
  check(!(await boss.isVisible("[data-testid=team-row]:has-text('(you)') button:has-text('Switch off')")), "…no switch-off button on your own row");
  check(Number(sql("select count(*) from platform_audit where action = 'team_update'")) >= 3, "changes are in the audit log");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
