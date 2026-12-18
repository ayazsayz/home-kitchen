// Billing: invoices issued before paid-until, overdue and pause after the grace days, "I've paid" reported by the
// owner and confirmed / rejected in the portal, payments recorded by the platform, one-off and void invoices,
// paid-until moving on, the red bar, the paused Plan page, and who may do what.
const { chromium } = require("playwright");
const { BASE, sql, check, login, finish, PLATFORM, HOSTS, platformLogin } = require("./lib");

const ADMIN = "88888888-8888-8888-8888-888888888888";
const cleanup = () => {
  sql("delete from platform_audit; delete from invoices where description = 'Other shop'; delete from restaurants where slug = 'bill-bistro'");
  sql(`delete from auth.users where email in ('bill@test.com') or id = '${ADMIN}'`);
};
const R = () => sql("select id from restaurants where slug = 'bill-bistro'");
const status = () => sql("select status from restaurants where slug = 'bill-bistro'");

(async () => {
  cleanup();
  sql(`insert into auth.users (id, email, encrypted_password) values ('${ADMIN}', 'billing@platform.test', 'secret123')`);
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

  // ---- a new restaurant on Basic with a 3-day trial
  const a = await newPage();
  await platformLogin(a, "billing@platform.test");
  await a.goto(`${PLATFORM}/platform`);
  const basic = sql("select id from plans where code = 'basic'");
  const made = await api(a, "/api/platform/restaurants", "POST", { name: "Bill Bistro", slug: "bill-bistro", country: "PK", status: "trial", ownerName: "Bill", ownerEmail: "bill@test.com", ownerPassword: "secret123", planId: basic, trialDays: 3 });
  check(made.status === 200, `restaurant created (${made.status} ${JSON.stringify(made.body)})`);
  const rid = R();
  check(sql(`select abs(extract(epoch from paid_until - trial_ends_at)) < 5 from restaurants where id = '${rid}'`) === "t", "billing starts when the trial ends (paid until = trial end)");

  // ---- billing run issues the first invoice (trial ends within 7 days); running again doesn't repeat it
  await a.click("[data-testid=tab-billing]");
  await a.click("button:has-text('Run billing now')");
  await a.waitForSelector("[data-testid=billing-msg]");
  check(sql(`select count(*) || '|' || max(amount) || '|' || max(status) from invoices where restaurant_id = '${rid}'`) === "1|4999.00|open", "first invoice: Basic monthly price, open");
  check(sql(`select abs(extract(epoch from i.due_at - r.paid_until)) < 5 from invoices i join restaurants r on r.id = i.restaurant_id where r.id = '${rid}'`) === "t", "…due when the trial ends");
  await api(a, "/api/platform/billing/run", "POST");
  check(sql(`select count(*) from invoices where restaurant_id = '${rid}'`) === "1", "running billing twice doesn't make a second invoice");
  check(sql(`select number ~ '^INV-[0-9]{4}-[0-9]{4}$' from invoices where restaurant_id = '${rid}'`) === "t", "invoice numbered INV-<year>-<0001>");

  // ---- owner sees it
  const o = await newPage();
  await login(o, "bill@test.com");
  await o.goto(`${BASE}/admin/plan`);
  await o.waitForSelector("[data-testid=invoice-row]");
  check((await o.textContent("[data-testid=invoice-row]")).includes("4,999") && (await o.textContent("[data-testid=invoice-row]")).includes("Due"), "owner sees the invoice on the Plan page");
  await o.click("[data-testid=invoice-row] a");
  await o.waitForSelector("[data-testid=invoice-doc]");
  check((await o.textContent("[data-testid=invoice-status]")) === "DUE", "printable invoice opens (DUE)");

  // ---- past due → overdue, with the red bar
  const inv = sql(`select id from invoices where restaurant_id = '${rid}'`);
  sql(`update invoices set due_at = now() - interval '1 day' where id = '${inv}'`);
  await api(a, "/api/platform/billing/run", "POST");
  check(status() === "overdue", "unpaid after the due date → overdue");
  check(sql(`select details->>'why' from platform_audit where action = 'restaurant_update' and restaurant_id = '${rid}' order by id desc limit 1`).includes("unpaid"), "…logged with the reason");
  await o.goto(`${BASE}/admin`);
  await o.waitForSelector("[data-testid=overdue-bar]");
  check(true, "owner sees the red overdue bar");

  // ---- owner reports a payment; platform rejects, owner reports again, platform confirms
  const report = async (ref) => {
    await o.goto(`${BASE}/admin/plan`);
    await o.click("button:has-text(\"I've paid\")");
    await o.selectOption("[aria-label='How you paid']", "jazzcash");
    await o.fill("[aria-label=Reference]", ref);
    await o.click("[data-testid=report-form] button:has-text('Send')");
    await o.waitForSelector("text=we'll confirm your payment");
  };
  await report("TX-WRONG");
  check(sql(`select status || '|' || method from payments where invoice_id = '${inv}'`) === "pending|jazzcash", "reported payment waits for checking");
  check(status() === "overdue", "…and changes nothing until confirmed");
  await a.reload();
  await a.click("[data-testid=tab-billing]");
  await a.click("[data-testid=pending-payment]:has-text('TX-WRONG') button:has-text('Reject')");
  await a.waitForTimeout(800);
  check(sql(`select status from payments where reference = 'TX-WRONG'`) === "rejected", "platform can reject it");
  await report("TX-123");
  await a.reload();
  await a.click("[data-testid=tab-billing]");
  await a.click("[data-testid=pending-payment]:has-text('TX-123') button:has-text('Confirm')");
  await a.waitForTimeout(1000);
  check(sql(`select status from invoices where id = '${inv}'`) === "paid", "confirmed payment marks the invoice paid");
  check(status() === "active", "…reactivates the restaurant");
  check(sql(`select abs(extract(epoch from r.paid_until - i.period_end)) < 5 from invoices i join restaurants r on r.id = i.restaurant_id where i.id = '${inv}'`) === "t", "…and moves paid-until to the end of the period");
  await o.goto(`${BASE}/admin`);
  await o.waitForTimeout(1000);
  check(!(await o.isVisible("[data-testid=overdue-bar]")), "red bar gone");

  // ---- one-off invoice long overdue → paused; staff screens closed except the Plan page
  const due = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  check((await api(a, "/api/platform/invoices", "POST", { restaurant_id: rid, description: "Set-up and menu entry", amount: 3000, currency: "PKR", due_at: due })).status === 200, "one-off invoice created");
  await api(a, "/api/platform/billing/run", "POST");
  check(status() === "suspended", "unpaid past the grace days → paused");
  await o.goto(`${BASE}/admin/menu`);
  await o.waitForSelector("[data-testid=paused]");
  check(o.url().includes("/admin/plan"), "paused restaurant's staff are sent to the Plan page");
  // a support login still gets in
  const sup = await api(a, "/api/platform/support", "POST", { restaurant_id: rid, reason: "Check before unpausing" });
  check(sup.status === 200, "support login on a paused restaurant");
  await a.goto(sup.body.url); // one-time sign-in on the restaurant's address
  const RA = new URL(a.url()).origin;
  await a.goto(`${RA}/admin/menu`);
  check(a.url().endsWith("/admin/menu"), "…can still open its screens");
  await a.goto(`${PLATFORM}/platform`);
  await api(a, "/api/platform/support/end", "POST");

  // platform records the payment it received → active again
  await a.goto(`${PLATFORM}/platform`);
  await a.click("[data-testid=tab-billing]");
  await a.click("[data-testid=invoice]:has-text('Set-up and menu entry') button:has-text('Record payment')");
  await a.fill("[aria-label='Payment reference']", "BANK-77");
  await a.click("[data-testid=record-payment] button:has-text('Save')");
  await a.waitForTimeout(1000);
  check(sql(`select status from invoices where description = 'Set-up and menu entry'`) === "paid" && status() === "active", "recorded payment → paid and unpaused");
  await o.goto(`${BASE}/admin/menu`);
  check(o.url().endsWith("/admin/menu"), "staff screens open again");

  // ---- void
  await api(a, "/api/platform/invoices", "POST", { restaurant_id: rid, description: "Mistake", amount: 100, currency: "PKR", due_at: due });
  await a.reload();
  await a.click("[data-testid=tab-billing]");
  await a.click("[data-testid=invoice]:has-text('Mistake') button:has-text('Void')");
  await a.waitForTimeout(800);
  check(sql("select status from invoices where description = 'Mistake'") === "void", "open invoice can be voided");
  await api(a, "/api/platform/billing/run", "POST");
  check(status() === "active", "void invoices never make a restaurant overdue");

  // ---- who can't
  check((await api(o, "/api/platform/invoices", "GET")).status === 404, "owners can't use the portal billing API (not on their address)");
  check((await api(o, "/api/admin/billing", "POST", { invoice_id: sql("select id from invoices where status = 'paid' limit 1"), amount: 1, method: "bank", reference: "x" })).status === 409, "can't report a payment for a paid invoice");
  await api(a, "/api/platform/invoices", "POST", { restaurant_id: sql("select id from restaurants where is_default"), description: "Other shop", amount: 50, currency: "PKR", due_at: due });
  const other = sql("select id from invoices where description = 'Other shop'");
  check((await api(o, "/api/admin/billing", "POST", { invoice_id: other, amount: 1, method: "bank", reference: "x" })).status === 409, "can't report against another restaurant's invoice");
  let direct = "";
  try { sql("set role authenticated; select count(*) from invoices"); } catch (e) { direct = String(e.stderr || e.message); }
  check(/permission denied/.test(direct), "invoices aren't readable directly through the API");
  const cron = await fetch(`${BASE}/api/cron/billing`);
  check(cron.status === 401, "billing cron needs the secret");
  check(Number(sql("select count(*) from platform_audit where action in ('invoice_issue','payment_report','payment_reject','payment_confirm','payment_record','invoice_paid','invoice_void')")) >= 8, "billing steps are in the audit log");

  await b.close();
  cleanup();
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
