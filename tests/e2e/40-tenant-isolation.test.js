// Multi-restaurant security: staff of one restaurant can never see or change another restaurant's data,
// order numbers run per restaurant, and keys that were unique per shop are now unique per restaurant.
const { sql, check, finish } = require("./lib");
const fs = require("fs");
const path = require("path");

const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, "../../.env.local"), "utf8").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const API = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

async function signIn(email) {
  const r = await fetch(`${API}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email, password: "secret123" }) });
  return (await r.json()).access_token;
}
const rest = async (token, method, p, body) => {
  const r = await fetch(`${API}/rest/v1/${p}`, {
    method, headers: { apikey: ANON, authorization: `Bearer ${token || ANON}`, "content-type": "application/json", prefer: "return=representation" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
};

(async () => {
  // ---- a second restaurant with its own owner, branch, dish and order
  sql("delete from restaurants where slug = 'pizza-place'; delete from auth.users where email in ('owner2@test.com', 'cook2@test.com')");
  const r1 = sql("select id from restaurants where is_default");
  const r2 = sql("insert into restaurants (slug, name) values ('pizza-place', 'Pizza Place') returning id");
  sql(`insert into branches (restaurant_id, name, slug, is_main) values ('${r2}', 'Main', 'main', true)`);
  sql(`insert into settings (restaurant_id, name) values ('${r2}', 'Pizza Place')`);
  sql("insert into auth.users (id, email, encrypted_password) values ('22222222-2222-2222-2222-222222222222', 'owner2@test.com', 'secret123')");
  sql(`insert into staff (user_id, name, email, role, active, restaurant_id) values ('22222222-2222-2222-2222-222222222222', 'owner2', 'owner2@test.com', 'owner', true, '${r2}')`);
  const cat2 = sql(`insert into categories (name, sort, restaurant_id) values ('Pizza', 1, '${r2}') returning id`);
  const pizza = sql(`insert into menu_items (category_id, name, price, restaurant_id) values ('${cat2}', 'Margherita', 1200, '${r2}') returning id`);

  // order numbers: each restaurant counts on its own
  const n1 = Number(sql(`insert into orders (order_type, customer_name, customer_phone, subtotal, total, restaurant_id) values ('pickup','A','+923000000001',10,10,'${r1}') returning order_no`));
  const p1 = Number(sql(`insert into orders (order_type, customer_name, customer_phone, subtotal, total, restaurant_id) values ('pickup','Pizza 1','+923000000002',1200,1200,'${r2}') returning order_no`));
  const p2 = Number(sql(`insert into orders (order_type, customer_name, customer_phone, subtotal, total, restaurant_id) values ('pickup','Pizza 2','+923000000003',1200,1200,'${r2}') returning order_no`));
  const n2 = Number(sql(`insert into orders (order_type, customer_name, customer_phone, subtotal, total, restaurant_id) values ('pickup','B','+923000000004',10,10,'${r1}') returning order_no`));
  check(p1 === 1 && p2 === 2, `new restaurant's orders start at #1 (${p1}, ${p2})`);
  check(n2 === n1 + 1, `existing restaurant keeps its own numbering (${n1} → ${n2})`);
  check(sql(`select count(*) from orders where restaurant_id='${r2}' and branch_id = (select id from branches where restaurant_id='${r2}' and is_main)`) === "2",
    "orders land in the restaurant's main branch");

  const t1 = await signIn("owner@test.com");
  const t2 = await signIn("owner2@test.com");
  check(!!t1 && !!t2, "both owners can sign in");

  // ---- reading
  const o2 = await rest(t2, "GET", "orders?select=id,customer_name,restaurant_id");
  check(o2.status === 200 && o2.data.length === 2 && o2.data.every((o) => o.restaurant_id === r2), `Pizza owner sees only their 2 orders (${o2.data.length})`);
  const o1 = await rest(t1, "GET", "orders?select=id,restaurant_id");
  check(o1.data.length > 0 && o1.data.every((o) => o.restaurant_id === r1), "Burger owner sees none of Pizza's orders");
  const s2 = await rest(t2, "GET", "staff?select=email");
  check(s2.data.length === 1 && s2.data[0].email === "owner2@test.com", "staff list shows only their own team");
  const ex2 = await rest(t2, "GET", "expenses?select=id");
  check(ex2.data.length === 0, "can't read the other restaurant's expenses");
  const rs = await rest(t2, "GET", "restaurants?select=slug");
  check(rs.data.length === 1 && rs.data[0].slug === "pizza-place", "sees only their own restaurant record");

  // ---- changing
  const victim = sql(`select id from orders where restaurant_id='${r1}' order by created_at desc limit 1`);
  const up = await rest(t2, "PATCH", `orders?id=eq.${victim}`, { status: "rejected" });
  check(up.data.length === 0 && sql(`select status from orders where id='${victim}'`) !== "rejected", "can't change another restaurant's order");
  const burgerDish = sql(`select id from menu_items where restaurant_id='${r1}' limit 1`);
  const mp = await rest(t2, "PATCH", `menu_items?id=eq.${burgerDish}`, { price: 1 });
  check(mp.data.length === 0, "can't change another restaurant's menu");
  const ins = await rest(t2, "POST", "menu_items", { name: "Sneaky", price: 1, restaurant_id: r1 });
  check(ins.status >= 400 && sql("select count(*) from menu_items where name='Sneaky'") === "0", "can't add dishes to another restaurant");
  const own = await rest(t2, "POST", "menu_items", { name: "Pepperoni", price: 1400, category_id: cat2 });
  check(own.status === 201 && own.data[0].restaurant_id === r2, "a new dish goes to the owner's own restaurant automatically");
  const del = await rest(t2, "DELETE", `orders?id=eq.${victim}`);
  check(del.data.length === 0 && sql(`select count(*) from orders where id='${victim}'`) === "1", "can't delete another restaurant's order");
  const st = await rest(t2, "POST", "staff", { user_id: "11111111-1111-1111-1111-111111111111", name: "x", role: "owner", restaurant_id: r1 });
  check(st.status >= 400, "can't add staff to another restaurant");

  // recipes can't mix restaurants
  const stock1 = sql(`insert into stock_items (name, unit, qty, restaurant_id) values ('Flour', 'kg', 5, '${r1}') returning id`);
  const rl = await rest(t2, "POST", "recipe_lines", { menu_item_id: pizza, stock_item_id: stock1, qty: 1 });
  check(rl.status >= 400, "can't use another restaurant's stock in a recipe");

  // ---- keys that are now per restaurant
  sql(`insert into promo_codes (code, kind, value, active, restaurant_id) values ('SAME10', 'percent', 10, true, '${r1}') on conflict do nothing`);
  const pc = await rest(t2, "POST", "promo_codes", { code: "SAME10", kind: "percent", value: 10, active: true });
  check(pc.status === 201, "both restaurants can have the same promo code");
  const bp = await rest(t2, "POST", "blocked_phones", { phone: "+923000000009", reason: "test" });
  sql(`insert into blocked_phones (phone, reason, restaurant_id) values ('+923000000009', 'test', '${r1}') on conflict do nothing`);
  check(bp.status === 201 && sql("select count(*) from blocked_phones where phone='+923000000009'") === "2", "blocking a number only blocks it at that restaurant");
  const dc = await rest(t2, "POST", "day_closings", { day: "2026-01-01", orders: 0, net_sales: 0, expected_cash: 0, counted_cash: 0 });
  check(dc.status === 201, `day closing per restaurant (${dc.status})`);

  // ---- customers (not signed in) still read menus, never orders
  const anonOrders = await rest(null, "GET", "orders?select=id");
  check(Array.isArray(anonOrders.data) && anonOrders.data.length === 0, "customers can't list orders");
  const anonBranches = await rest(null, "GET", `branches?select=name&restaurant_id=eq.${r2}`);
  check(anonBranches.data.length === 1, "customers can see a restaurant's branches");

  // clean up so other tests start from the usual data
  sql("delete from restaurants where slug = 'pizza-place'; delete from auth.users where email = 'owner2@test.com'; delete from stock_items where name = 'Flour'; delete from promo_codes where code = 'SAME10'; delete from blocked_phones where phone = '+923000000009'");
  sql("delete from orders where customer_name in ('A', 'B')");
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
