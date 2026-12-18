// Paying invoices by card (stand-in Stripe from gateway.js): cancel, pay and return, the webhook, a missed webhook
// picked up by the billing job, paying only the balance, and forged webhooks changing nothing.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish, PLATFORM, HOSTS, platformLogin } = require("./lib");

const ADMIN = "99999999-9999-9999-9999-999999999999";
const cleanup = () => {
  sql("delete from platform_audit; delete from invoices where description = 'Other shop card'; delete from restaurants where slug = 'card-cafe'");
  sql(`delete from auth.users where email = 'card@test.com' or id = '${ADMIN}'`);
};

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${ADMIN}', 'cardadmin@platform.test', 'secret123')`);
  sql(`insert into platform_admins (user_id, role) values ('${ADMIN}', 'super_admin') on conflict do nothing`);
  const b = await chromium.launch({ args: HOSTS });
  const newPage = async () => {
    const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.on("pageerror", (e) => check(false, "page error: " + e.message));
    p.on("dialog", (d) => d.accept());
    return p;
  };
  const api = (page, url, method, body) => page.evaluate(async ([url, method, body]) => {
    const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, [url, method, body]);

  const a = await newPage();
  await platformLogin(a, "cardadmin@platform.test");
  await a.goto(`${PLATFORM}/platform`);
  await api(a, "/api/platform/restaurants", "POST", { name: "Card Cafe", slug: "card-cafe", country: "PK", status: "active", ownerName: "Cara", ownerEmail: "card@test.com", ownerPassword: "secret123", planId: sql("select id from plans where code = 'basic'"), trialDays: 0 });
  const rid = sql("select id from restaurants where slug = 'card-cafe'");
  await api(a, "/api/platform/billing/run", "POST");
  const inv = sql(`select id from invoices where restaurant_id = '${rid}'`);
  check(!!inv, "first invoice issued");
  await a.click("[data-testid=tab-billing]");
  check((await a.textContent("[data-testid=card-status]")).includes("on"), "portal shows card payments are on");

  // ---- owner: cancel on the payment page
  const o = await newPage();
  await login(o, "card@test.com");
  await o.goto(`${BASE}/admin/plan`);
  await Promise.all([o.waitForURL(/\/stripe\/pay\//), o.click("button:has-text('Pay by card')")]);
  check((await o.textContent("#amount")) === "pkr 499900", `payment page charges the invoice in minor units (${await o.textContent("#amount")})`);
  check((await o.textContent("#what")).startsWith("INV-"), "…named after the invoice");
  await Promise.all([o.waitForURL(/\/admin\/plan/), o.click("#cancel")]);
  check((await o.textContent("[data-testid=card-result]")).includes("cancelled"), "cancelling comes back with a note");
  check(sql(`select status from invoices where id = '${inv}'`) === "open", "…and the invoice stays open");

  // ---- pay
  await Promise.all([o.waitForURL(/\/stripe\/pay\//), o.click("button:has-text('Pay by card')")]);
  await Promise.all([o.waitForURL(/\/admin\/plan\?checkout=/), o.click("#pay")]);
  check((await o.textContent("[data-testid=card-result]")).includes("went through"), "paying comes back with a thank-you");
  check(sql(`select status from invoices where id = '${inv}'`) === "paid", "invoice paid");
  check(sql(`select method || '|' || status || '|' || (reference like 'cs_test_%') from payments where invoice_id = '${inv}'`) === "card|confirmed|true", "card payment recorded with the provider's reference");
  check(sql(`select abs(extract(epoch from r.paid_until - i.period_end)) < 5 from invoices i join restaurants r on r.id = i.restaurant_id where i.id = '${inv}'`) === "t", "paid-until moved on");
  await o.reload();
  await api(a, "/api/platform/billing/run", "POST");
  check(sql(`select count(*) from payments where invoice_id = '${inv}'`) === "1", "coming back twice or re-running billing adds no second payment");

  // ---- webhook, and paying only the balance
  const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  await api(a, "/api/platform/invoices", "POST", { restaurant_id: rid, description: "Menu photos", amount: 3000, currency: "PKR", due_at: due });
  const inv2 = sql(`select id from invoices where description = 'Menu photos'`);
  await api(a, `/api/platform/invoices/${inv2}/payments`, "POST", { amount: 1000, method: "cash", reference: "" });
  const start = await api(o, "/api/admin/billing/checkout", "POST", { invoice_id: inv2 });
  check(start.status === 200 && start.body.url.includes("/stripe/pay/"), "checkout started through the API");
  check(sql(`select amount from invoice_checkouts where invoice_id = '${inv2}'`) === "2000.00", "card checkout is for the balance only (3000 − 1000 paid)");
  const ref = sql(`select ref from invoice_checkouts where invoice_id = '${inv2}'`);
  // forged webhook before paying: nothing changes
  await fetch(`${BASE}/api/billing/webhook`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "checkout.session.completed", data: { object: { id: ref, payment_status: "paid" } } }) });
  check(sql(`select status from invoices where id = '${inv2}'`) === "open", "a webhook saying 'paid' isn't trusted — the provider is asked");
  const GW = new URL(start.body.url).origin; // the stand-in Stripe's payment page
  await fetch(`${GW}/stripe/pay/${ref}/pay`, { redirect: "manual" });
  await fetch(`${BASE}/api/billing/webhook`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data: { object: { id: ref } } }) });
  check(sql(`select status from invoices where id = '${inv2}'`) === "paid", "webhook → paid");

  // ---- missed webhook: the daily job picks it up
  await api(a, "/api/platform/invoices", "POST", { restaurant_id: rid, description: "Extra branch set-up", amount: 1500, currency: "PKR", due_at: due });
  const inv3 = sql(`select id from invoices where description = 'Extra branch set-up'`);
  await api(o, "/api/admin/billing/checkout", "POST", { invoice_id: inv3 });
  const ref3 = sql(`select ref from invoice_checkouts where invoice_id = '${inv3}'`);
  await fetch(`${GW}/stripe/pay/${ref3}/pay`, { redirect: "manual" });
  const run = await api(a, "/api/platform/billing/run", "POST");
  check(run.body.cardPaid === 1 && sql(`select status from invoices where id = '${inv3}'`) === "paid", "billing job finds card payments whose webhook was missed");

  // ---- rules
  check((await api(o, "/api/admin/billing/checkout", "POST", { invoice_id: inv })).status === 409, "a paid invoice can't be paid again");
  await api(a, "/api/platform/invoices", "POST", { restaurant_id: sql("select id from restaurants where is_default"), description: "Other shop card", amount: 50, currency: "PKR", due_at: due });
  const other = sql("select id from invoices where description = 'Other shop card'");
  check((await api(o, "/api/admin/billing/checkout", "POST", { invoice_id: other })).status === 409, "can't pay another restaurant's invoice");
  check(Number(sql("select count(*) from platform_audit where action = 'card_checkout'")) >= 3, "card checkouts are in the audit log");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
