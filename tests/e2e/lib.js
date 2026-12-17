// Shared helpers for the end-to-end tests.
const { execSync } = require("child_process");
const BASE = process.env.APP_URL || "http://127.0.0.1:3000";
// the platform portal's own address (PLATFORM_HOST=admin.test.local); *.test.local is mapped to this machine
const PORT = new URL(BASE).port || "80";
const PLATFORM = `http://admin.test.local:${PORT}`;
const HOSTS = ["--host-resolver-rules=MAP *.test.local 127.0.0.1, MAP test.local 127.0.0.1"];
/** run SQL on the test database (PG* environment variables) */
const sql = (q) => execSync(`psql -XqtAc "${q.replace(/"/g, '\\"')}"`).toString().trim();
let failures = 0;
const check = (c, m) => { console.log(`${c ? "PASS" : "FAIL"}  ${m}`); if (!c) failures++; };
const failed = () => failures;
async function login(page, email = "owner@test.com", password = "secret123") {
  await page.goto(`${BASE}/admin/login`);
  await page.fill("input[type=email]", email);
  await page.fill("input[type=password]", password);
  await page.click("button:has-text('Sign in')");
  await page.waitForURL((u) => !u.pathname.endsWith("/login"));
}
/** Signs a platform user in on the portal's own address. */
async function platformLogin(page, email, password = "secret123") {
  await page.goto(`${PLATFORM}/platform/login`);
  await page.fill("input[type=email]", email);
  await page.fill("input[type=password]", password);
  await page.click("button:has-text('Sign in')");
  await page.waitForURL((u) => u.pathname === "/platform");
}
function finish() {
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
}
module.exports = { BASE, PLATFORM, HOSTS, sql, check, failed, login, platformLogin, finish };
