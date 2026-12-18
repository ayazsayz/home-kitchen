// Platform security: two-step sign-in (required), the portal's own session cookie (not just the password),
// idle time-out, codes used once, super admins resetting someone's two-step, and the allowed-address list.
// Starts two extra copies of the built app: 3205 (two-step required, 6-second idle limit) and 3206 (address list).
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const { sql, check, finish, HOSTS } = require("./lib");

const ROOT = path.resolve(__dirname, "../..");
const SEC = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const SEC2 = "cccccccc-cccc-cccc-cccc-cccccccccccd";
const A = 3205, B = 3206;
const PA = `http://admin.test.local:${A}`;
const kids = [];
const start = (port, env) => kids.push(spawn("npx", ["next", "start", "-p", String(port)], { cwd: ROOT, env: { ...process.env, ...env }, stdio: "ignore", detached: true }));
const stop = () => kids.forEach((c) => { try { process.kill(-c.pid); } catch {} });
const get = (port, host, p, headers = {}) => new Promise((resolve) => {
  const req = http.request({ host: "127.0.0.1", port, path: p, headers: { host: `${host}:${port}`, ...headers } }, (res) => {
    res.resume();
    res.on("end", () => resolve({ status: res.statusCode, location: res.headers.location || "" }));
  });
  req.on("error", () => resolve({ status: 0 }));
  req.end();
});
const ready = async (port) => {
  for (let i = 0; i < 60; i++) {
    if ((await get(port, "127.0.0.1", "/")).status) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};
// authenticator app, in the test
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const code = (secret, offset = 0) => {
  let bits = "";
  for (const c of secret) bits += B32.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = crypto.createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, "0");
};
const cleanup = () => sql(`delete from platform_audit; delete from auth.users where id in ('${SEC}', '${SEC2}')`);

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${SEC}', 'sec@platform.test', 'secret123'), ('${SEC2}', 'sec2@platform.test', 'secret123')`);
  sql(`insert into platform_admins (user_id, email, role) values ('${SEC}', 'sec@platform.test', 'super_admin'), ('${SEC2}', 'sec2@platform.test', 'support')`);
  start(A, { PLATFORM_REQUIRE_MFA: "true", PLATFORM_IDLE_MINUTES: "0.1" });
  start(B, { PLATFORM_ALLOWED_IPS: "10.1.2.0/24, 172.16.0.9" });
  check(await ready(A) && await ready(B), "test copies started");

  const b = await chromium.launch({ args: HOSTS });
  const page = async () => {
    const ctx = await b.newContext();
    const p = await ctx.newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };
  const password = async (p, email) => {
    await p.goto(`${PA}/platform/login`);
    await p.fill("input[type=email]", email);
    await p.fill("input[type=password]", "secret123");
    await p.click("button:has-text('Sign in')");
  };
  const api = (p, url, method = "GET", body) => p.evaluate(async ([url, method, body]) => {
    const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, [url, method, body]);

  // ---- first sign-in: must set up the authenticator app
  const p1 = await page();
  await password(p1, "sec@platform.test");
  await p1.waitForSelector("[data-testid=mfa-secret]");
  check((await p1.getAttribute("[data-testid=platform-login]", "data-step")) === "enroll", "two-step required: first sign-in asks to set it up");
  check(await p1.isVisible("img[alt^='QR code']"), "…with a QR code");
  const secret = await p1.getAttribute("[data-testid=mfa-secret]", "data-secret");
  await p1.fill("[data-testid=mfa-setup] input[aria-label='Code from the app']", "000000");
  await p1.click("button:has-text('Turn on')");
  await p1.waitForSelector("[data-testid=mfa-setup] [role=alert]");
  check(true, "a wrong code doesn't turn it on");
  await p1.fill("[data-testid=mfa-setup] input[aria-label='Code from the app']", code(secret));
  await Promise.all([p1.waitForURL(`${PA}/platform`), p1.click("button:has-text('Turn on')")]);
  check(sql(`select enabled_at is not null and secret not like '%${secret}%' from platform_mfa where user_id = '${SEC}'`) === "t", "two-step on; the secret is stored encrypted");
  const ck = (await p1.context().cookies()).find((c) => c.name === "hk_platform");
  check(!!ck && ck.httpOnly, "portal session cookie set (not readable by page scripts)");

  // ---- next sign-in: password + code; codes work once
  const p2 = await page();
  await password(p2, "sec@platform.test");
  await p2.waitForSelector("input[aria-label='Code from the app']");
  check((await p2.getAttribute("[data-testid=platform-login]", "data-step")) === "code", "next sign-in asks for the code");
  // password alone isn't enough
  check((await api(p2, "/api/platform/restaurants", "POST", {})).status === 401, "password only: portal APIs refused");
  await p2.goto(`${PA}/platform`);
  check(p2.url().startsWith(`${PA}/platform/login`), "…and the portal page sends back to sign-in");
  check((await api(p2, "/api/platform/mfa/enroll", "POST")).status === 403, "…and can't replace the authenticator app");
  await password(p2, "sec@platform.test");
  await p2.waitForSelector("input[aria-label='Code from the app']");
  await p2.fill("input[aria-label='Code from the app']", "123456");
  await p2.click("button:has-text('Continue')");
  await p2.waitForSelector("[data-testid=platform-login] [role=alert]");
  check(sql("select count(*) from platform_audit where action = 'sign_in_failed'") === "1", "wrong code refused and logged");
  const c2 = code(secret, 1); // next step's code (allowed for clock drift) — not used yet
  await p2.fill("input[aria-label='Code from the app']", c2);
  await Promise.all([p2.waitForURL(`${PA}/platform`), p2.click("button:has-text('Continue')")]);
  check(true, "right code signs in");
  const p3 = await page();
  await password(p3, "sec@platform.test");
  await p3.waitForSelector("input[aria-label='Code from the app']");
  await p3.fill("input[aria-label='Code from the app']", c2);
  await p3.click("button:has-text('Continue')");
  await p3.waitForSelector("[data-testid=platform-login] [role=alert]");
  check((await p3.textContent("[data-testid=platform-login] [role=alert]")).includes("already used"), "the same code can't be used twice");

  // ---- forged cookie
  const p4 = await page();
  await password(p4, "sec@platform.test");
  await p4.waitForSelector("input[aria-label='Code from the app']");
  await p4.context().addCookies([{ name: "hk_platform", value: "eyJ1IjoiY2NjY2NjY2MtY2NjYy1jY2NjLWNjY2MtY2NjY2NjY2NjY2NjIiwiZXhwIjo5OTk5OTk5OTk5OTk5fQ.bad", url: PA }]);
  check((await api(p4, "/api/platform/audit")).status === 401, "a made-up session cookie is refused");

  // ---- super admin resets someone else's two-step
  sql(`insert into platform_mfa (user_id, secret, enabled_at) values ('${SEC2}', 'x', now())`);
  const reset = await api(p2, `/api/platform/team/${SEC2}`, "PATCH", { reset_mfa: true });
  check(reset.status === 200 && sql(`select count(*) from platform_mfa where user_id = '${SEC2}'`) === "0", "super admin resets a lost phone's two-step");
  check((await api(p2, `/api/platform/team/${SEC}`, "PATCH", { reset_mfa: true })).status === 409, "…but not their own");

  // ---- idle time-out (6 seconds in this copy)
  await new Promise((r) => setTimeout(r, 7000));
  await p2.goto(`${PA}/platform`);
  await p2.waitForSelector("[data-testid=expired-note]");
  check(p2.url().includes("/platform/login?expired=1"), "idle too long: signed out of the portal, with a note");

  // ---- allowed addresses (copy B)
  const ok = await get(B, "admin.test.local", "/platform/login", { "x-real-ip": "10.1.2.77" });
  const ok2 = await get(B, "admin.test.local", "/platform/login", { "x-real-ip": "172.16.0.9" });
  const no = await get(B, "admin.test.local", "/platform/login", { "x-real-ip": "192.168.5.5" });
  check(ok.status === 200 && ok2.status === 200, "listed address ranges reach the portal");
  check(no.status === 403, "other addresses get 403");
  check((await get(B, "127.0.0.1", "/", { "x-real-ip": "192.168.5.5" })).status === 200, "restaurant pages aren't affected");

  await b.close();
  stop();
  cleanup();
  finish();
})().catch((e) => { console.error(e); stop(); process.exit(1); });
