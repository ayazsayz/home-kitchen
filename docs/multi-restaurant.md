# Multi-restaurant design

One shared system (one Supabase project, one deploy). Every restaurant's data lives in the same tables,
tagged with `restaurant_id`, and the database security rules keep restaurants apart.

## Data model (migration 020)

| Table | What it holds |
| --- | --- |
| `restaurants` | One row per client: `slug` (web address), `name`, `status` (trial / active / overdue / suspended / cancelled), `next_order_no` |
| `branches` | A restaurant's outlets. Exactly one `is_main` per restaurant |
| `restaurant_domains` | Custom web addresses → restaurant |
| `platform_admins` | Users who can open the platform portal (not tied to a restaurant) |

- `restaurant_id` is on every restaurant-owned table, including settings, menu, orders, staff, stock, promos, expenses, reviews and suppliers.
- Child tables (`order_items`, `recipe_lines`, `purchase_lines`) follow their parent row.
- `branch_id` is on `orders`, `day_closings`, `cash_handovers` and `expenses`. When it isn't given, the row goes to the restaurant's main branch.
- `staff.branch_ids` lists the branches a staff member works at. Empty (`null`) means all branches.
- Order numbers run per restaurant: each restaurant starts at #1, and numbers are unique per restaurant.
- Settings are one row per restaurant. The Burger Rack keeps `id = 1`.
- Promo codes, blocked numbers, customer notes and day closings are unique per restaurant (day closings per branch).

## Security rules

- `has_role_in(restaurant_id, roles)` replaces `has_role(roles)` in every rule. A role only counts in the staff member's own restaurant.
- Customers (not signed in) can still read menus, categories, zones, settings and branches. They can't read orders.
- `tests/e2e/40-tenant-isolation.test.js` checks this:
  - reads, changes, deletes and new dishes;
  - adding staff;
  - recipes that mix restaurants;
  - per-restaurant order numbers and keys.

## Transitional defaults

`restaurant_id` defaults to `current_restaurant_id()`: the signed-in staff member's restaurant, otherwise the default restaurant. This kept the single-restaurant app working through step 1. Since step 2, the server passes `restaurant_id` explicitly, and the default only remains as a safety net.

## Which restaurant a request is for

- **Customer pages and APIs:** the middleware works out the restaurant from the web address (`src/lib/tenant-resolve.ts`):
  - `<slug>.<PLATFORM_DOMAIN>`, for example `pizza.itechouse.com`;
  - a custom domain from `restaurant_domains`;
  - anything else (today's address, localhost) goes to the default restaurant.
- **`/admin` and `/api/admin`:** the signed-in staff member's restaurant.
- **Unknown or stopped restaurants:** an unknown address gets 404; a suspended or cancelled restaurant gets "not taking orders".
- **The header:** the middleware passes the restaurant on in the `x-restaurant-id` header. It removes any copy the browser sends, so the header can't be faked.

## Server code

- `requestDb()` (in `src/lib/tenant.ts`) is the service-role client limited to the request's restaurant:
  - every select / update / delete on a restaurant table is filtered by `restaurant_id`;
  - every insert / upsert is stamped with it;
  - reads from child tables are filtered through their parent.
- Use `requestDb()` in server code instead of `supabaseAdmin()`. Card payments are the one exception: they are looked up by their unique id or payment reference.
- `withRestaurant(id, fn)` runs code for one restaurant outside a request. The daily cron uses it to go through every live restaurant.
- Staff order screens (POS): the order is refused if the staff member's restaurant isn't the address's restaurant.
- Browser staff screens filter by `clientRestaurantId()`, set by `<RestaurantMark>` in the admin layout.
- Migration 021:
  - menus, categories, delivery areas and settings are no longer readable by everyone (customer pages load them on the server);
  - photo and receipt files live in a `<restaurant id>/` folder, and staff can only manage their own folder.

## Going live with sub-domains (Vercel)

1. Set `PLATFORM_DOMAIN`, e.g. `itechouse.com`.
2. Add `*.itechouse.com` to the Vercel project.
3. Add a wildcard DNS record: `CNAME * cname.vercel-dns.com`.

For a custom domain, add it in Vercel and insert a row in `restaurant_domains`.

## Platform portal (`/platform`)

For the people who run the platform, not any one restaurant. Access requires a row in `platform_admins`.

**Make yourself a platform admin** (once, in Supabase → SQL Editor): create a login first (Authentication → Users → Add user), then:

```sql
insert into platform_admins (user_id) select id from auth.users where email = 'you@itechouse.com';
```

Open `/platform` on any address and sign in. Restaurant owners who open it get "No access", and its APIs return 403.

**What it does today:**
- **List:** every restaurant with status, owner, staff count, orders and sales for the last 30 days, and last order.
- **New restaurant:** name, web address (suggested from the name; reserved words like `admin` and `www` are refused), country preset, status, phone and address. Owner name, email and password are generated or typed. In one go it creates the restaurant, its Main branch, its settings and the owner's login. If any part fails, nothing is left half-created. The login details are shown, ready to send to the owner.
- **Status:** trial / active / overdue / suspended / cancelled. A suspended or cancelled restaurant's customer site shows "not taking orders" within a minute (`TENANT_CACHE_SECONDS`, default 60). Data is never deleted.

| Code | What it is |
| --- | --- |
| `src/lib/platform.ts` | Admin check, country presets, `createRestaurant`, `listRestaurants` |
| `src/app/platform/page.tsx`, `src/components/platform/PlatformHome.tsx` | The portal page |
| `src/app/api/platform/restaurants` | `GET` list, `POST` create, `PATCH [id]` status / name |

The login page accepts `?next=/platform` (only `/admin…` or `/platform…` paths) to come back after signing in.

## Branches (Phase 2)

### Data (migration 022)

| What | Where |
| --- | --- |
| Opening per branch | `branches.is_open`, `branches.hours` (null = the restaurant's hours), `map_lat/map_lng`; phone and address on the branch override the restaurant's |
| Menu per branch | `branch_menu (branch_id, menu_item_id, price, price_foodpanda, available)`: only what differs. A null price means the menu price; `available = false` means sold out at that branch |
| Delivery areas | `delivery_zones.branch_id`. Null means the area is served by every branch |
| Stock per branch | `stock_levels (branch_id, stock_item_id, qty)`. `stock_items.qty` stays the total across all branches. Stock moves carry `branch_id`: completed orders take from the order's branch, received purchases add to the purchase's branch |
| Staff per branch | `staff.branch_ids`. Null or empty means all branches. Order and delivery rules (`in_my_branches`) hide other branches' orders from staff limited to some branches |

### Which branch

`src/lib/branch.ts` decides the branch for each request.

- **Customers:** the branch picked in "📍 Ordering from" on the menu. It appears only when there are 2 or more branches, and is remembered in the `hk_branch` cookie. Otherwise they get the main branch. An order can also say `branch_id`.
- **Staff:** the branch chosen in the menu-bar switcher (`hk_staff_branch` cookie), limited to their own branches.
  - Unlimited staff can choose "All branches": boards show every branch, and POS orders go to the main branch.
  - Staff with only one branch don't see a switcher.
- **What it affects:** `getSettings()`, `getMenu()`, `getZones()` and `getAvailability()` apply the request's branch (its opening, hours, prices, sold-out marks, delivery areas and slot counts). The order API and order edits use the order's branch prices.

### Managing branches (staff screens)

| Screen | What you can do |
| --- | --- |
| Settings → 🏬 Branches (owner) | Add a branch, rename it, set address and phone, "Taking orders now", "Shown to customers and staff", and its own opening hours (one opening per day; otherwise the restaurant's hours). A branch with orders can't be deleted, only hidden |
| Menu → edit dish → 🏬 Branches | Per-branch price, foodpanda price and "Sold out". Blank means the menu's. Only differences are saved (`branch_menu`) |
| Menu list | With a branch chosen in the menu bar, the Available / Sold out switch is for that branch only. With "All branches" it's for the whole menu |
| Staff (owner) | "Branches" column: tick the branches someone works at. None ticked means all branches. The API refuses branches from other restaurants |
| Settings → Delivery → areas | "Branch" per area: "Every branch" or one branch |
| Stock | With a branch chosen: that branch's quantities, history, counting, adjusting and new items' opening stock. New purchases belong to the chosen branch. "All branches" shows totals; counting and adjusting need a branch |

`branches.restaurant_id` defaults to the signed-in owner's restaurant (added in 022), so owners can add branches from Settings.

### Reports per branch

All reports follow the branch chosen in the menu bar. With "All branches" they combine every branch.

| Screen | Per branch |
| --- | --- |
| Sales → Overview | Figures for the chosen branch, or all together. With "All branches" it adds a **By branch** table (orders, net sales, average order, share), also exported to Excel as a "Branches" sheet. A line under the tabs says which branch is shown |
| Sales → Day closing | Each branch counts its own drawer and closes its own day (`day_closings` key: restaurant, branch, day). With "All branches", closing is disabled with a note, and past closings from every branch are listed with the branch name (also in the Excel export) |
| Sales → Search orders | Only the chosen branch's orders. With "All branches", each order shows its branch |
| Expenses | Only the chosen branch's expenses, and its cash in hand. New expenses belong to the chosen branch (else main). Branch profit in Sales uses that branch's expenses |
| Rider cash handovers | Recorded with the chosen branch (else main). Rider balances stay per rider across branches |

`loadOrders()` and `loadExpenses()` in `src/lib/sales.ts` take an optional branch id.

## Plans and limits (Phase 3, migration 023)

### Data
- `plans`: code, name, monthly and yearly price, currency, limits, `features`, sort, `active` (offered to new restaurants).
- Limits: `max_branches`, `max_staff` (active logins), `max_orders_month` (calendar month, restaurant time zone), `max_menu_items`. Empty = unlimited.
- `restaurants` gets `plan_id`, `trial_ends_at` and `billing_cycle` (monthly / yearly).
- Starter plans: Basic, Pro, Business. Restaurants that existed before 023 are put on Business, so nothing changes for them.
- No plan on a restaurant = everything included.

### Features (which screens a plan includes)
- Listed in `src/lib/plans.ts` (`FEATURES`): customers, reviews, promos, sales, expenses, stock, foodpanda, excel, offline.
- Always included: orders, POS, deliveries, menu, staff, settings, Plan.
- Enforced in several places:
  - middleware: a screen not in the plan redirects to `/admin/plan?need=<feature>`;
  - staff menu: locked screens show 🔒 and open the Plan page;
  - `/api/orders`: foodpanda orders are refused without `foodpanda`, and the POS hides the foodpanda button;
  - Excel export buttons are hidden without `excel`;
  - saving orders offline is refused without `offline`.
- Browser screens read the features through `clientHas()` (`src/lib/restaurant-client.ts`, set by `<RestaurantMark>`).

### Limits
- Enforced by the `enforce_plan_limit()` trigger on branches, staff, menu_items and orders.
- Going over raises `PLAN_LIMIT:<kind>:<max>`, and `planLimitMessage()` turns that into a sentence for staff.
- Used in: Settings → Branches, Menu, the Staff API and `/api/orders`. Customers over the order limit see "can't take online orders right now".
- `plan_usage(rid)` returns `{branches, staff, menu_items, orders_month}`. Only the restaurant's own staff, platform admins and the server can read it.

### Screens
- **Restaurant — Plan (`/admin/plan`, owner and manager):**
  - the current plan, its price and trial days left;
  - usage against each limit, amber at 80% and red at 100%;
  - all offered plans side by side, and a WhatsApp link to change plan (`NEXT_PUBLIC_SUPPORT_WHATSAPP`).
- **Limit warning:** owners and managers see a bar on every staff screen when a limit is at 80% or more.
- **Portal → Plans tab:**
  - create and edit plans: prices, limits and included screens;
  - delete a plan only when no restaurant is on it (otherwise untick "Offered").
  - API: `/api/platform/plans` and `/api/platform/plans/[id]`.
- **Portal → Restaurants:**
  - a plan for each restaurant, and the trial end date while on trial;
  - staff and this month's orders against the plan's limits.
  - New restaurant: choose the plan and the trial length (default: the first offered plan, 14 days).

## Support login and audit log (Phase 3, migration 024)

### Log in as a restaurant
- Portal → Restaurants → **Log in** on a row. The admin enters a reason, which is required.
- The admin then works in `/admin` as that restaurant's **owner** for 60 minutes (`SUPPORT_MINUTES` in `src/lib/support.ts`).
- How it works:
  - a temporary staff row for the admin, with `support_until` and `support_reason`;
  - every screen and security rule therefore works exactly as for the owner;
  - anything the admin does is recorded under the name "Support · <email>".
- Ending:
  - **End support login** on the blue bar, or "End now" in the portal;
  - when the time runs out: `has_role_in()` stops honouring the row, `currentStaff()` and the middleware ignore it, and the portal removes it and logs "ran out";
  - the owner can remove it: Staff page → "Remove access".
- Support rows aren't listed as staff, don't count towards the plan's staff limit, and aren't counted as owners.
- A platform admin who is also a restaurant's staff member can't start a support login; use a separate platform login.
- Platform admins with no support login who open `/admin` are sent to `/platform`.

### Audit log
- Stored in the `platform_audit` table. Only the server writes it; platform admins can read it; nobody can change or delete entries.
- What is logged:
  - support login started (with the reason), ended, ran out, or removed by the restaurant;
  - restaurant created;
  - restaurant changes (status, name, plan, trial end, billing), with before and after values;
  - plans created, changed or deleted.
- Portal → **Audit log** tab: the latest 200 entries, which can be filtered by restaurant. API: `/api/platform/audit?restaurant=<id>`.

## Usage dashboard and announcements (Phase 3, migration 025)

### Portal → Usage
- **Tiles:**
  - restaurants with an order in the last 7 days;
  - orders today;
  - orders in the last 30 days, with the change against the 30 days before;
  - sales in the last 30 days, by currency;
  - monthly plan income: the plan prices of active and overdue restaurants, with yearly prices divided by 12.
- **Chart:** orders per day for the last 30 days.
- **Needs a look:** payment overdue, trial ending within 7 days or already ended, a limit at 80% or more, and active or trial restaurants with no orders in 7 days.
- **Table:** each restaurant's orders for 7 and 30 days, and the change against the 30 days before.
- Data comes from `platform_daily(days)`: orders and sales per restaurant per day, in each restaurant's time zone. Only the server can call it. The numbers are built in `platformUsage()` (`src/lib/platform.ts`).

### Portal → Announcements
- Messages shown at the top of restaurants' staff screens.
- Each one has a title, a message and a style (news, important or good news). It can be targeted by:
  - role (default: owners and managers);
  - plan and/or restaurant (none ticked = all);
  - start and end time, so it can be scheduled.
- Optionally, staff can dismiss it. Dismissals are saved in `announcement_reads`, and the portal shows how many staff have seen it.
- Edit, "End now", or delete. Publishing, changing, ending and deleting are all in the audit log.
- Only the server reads or writes the tables. Code: `src/lib/announcements.ts`, `AnnouncementBar` (staff screens), `AnnouncementsEditor` (portal). APIs:
  - `/api/platform/announcements` and `/api/platform/announcements/[id]` (portal);
  - `POST /api/admin/announcements` (staff dismiss).

## Billing (Phase 4, migration 026)

### Data
- `restaurants.paid_until`: the subscription is paid up to this moment. Empty = not billed. The default restaurant (the original install) is left empty.
- New restaurants start with `paid_until` = trial end (or now, with no trial).
- `invoices`:
  - numbered `INV-<year>-<0001>` (`next_invoice_number()`);
  - status open / paid / void, with a period, amount, currency and due date;
  - one per restaurant per period, so the job is safe to run twice.
- `payments`:
  - method: bank / cash / JazzCash / Easypaisa / card / other, plus a reference;
  - status: pending (reported by the restaurant), confirmed or rejected.
- Only the server reads or writes billing.

### Daily job: `runBilling()` in `src/lib/billing.ts`
- Called from `/api/cron/billing` (Vercel Cron 03:00 UTC, `CRON_SECRET`) or the portal's **Run billing now**.
- **Steps:**
  1. Issues the next period's invoice `BILLING_LEAD_DAYS` (default 7) before `paid_until`, due on `paid_until`. The amount is the plan's monthly or yearly price; free plans are marked paid straight away.
  2. A restaurant with an open invoice past its due date becomes **overdue**. Owners and managers see a red bar.
  3. `BILLING_GRACE_DAYS` (default 7) after the due date, it becomes **suspended** (paused). Customers can't order online, and staff screens redirect owners and managers to the Plan page; other roles get "No access". Support logins still work.
- When confirmed payments cover an invoice:
  - it's marked paid;
  - `paid_until` moves to the end of its period;
  - an overdue, suspended or trial restaurant with no other late invoices becomes **active**.
- Each step is in the audit log, and owners get an email when Resend is set up (`RESEND_API_KEY`, `BILLING_FROM`).
- Plan changes apply from the next invoice; there's no proration.

### Paying invoices by card (Phase 4 step 2, migration 027)
- The owner clicks **💳 Pay by card** on the Plan page. This opens the platform's Stripe Checkout or Ziina page for the invoice's **balance**.
- Coming back to `/admin/plan?checkout=<id>`:
  - asks the provider straight away, and on "paid" adds a confirmed `card` payment;
  - the invoice is then settled: paid, paid-until moved on, and the restaurant unpaused.
- `invoice_checkouts` has one row per checkout. A checkout is claimed (started → paid) before the payment is added, so returning twice, the webhook and the daily job never add it twice.
- **Webhook:** `/api/billing/webhook`. Only the payment id is read from it; the provider is always asked for the real status.
- The daily job also checks open checkouts from the last 2 days, in case a webhook was missed.
- A card payment for an invoice that was already paid or voided is logged as "Card paid for a closed invoice", so it can be refunded.
- **Env (the platform's own account, separate from restaurants' customer card payments):**
  - `BILLING_PAYMENT_PROVIDER` = `stripe` or `ziina`;
  - with `BILLING_STRIPE_SECRET_KEY`, or `BILLING_ZIINA_API_KEY` (+ `BILLING_ZIINA_TEST_MODE`).
  - Stripe can charge PKR from a UAE account; Ziina is for AED.
  - When none is set, the button is hidden and the portal's Billing tab shows "Card payments off".
- **Tests:** `gateway.js` has a stand-in Stripe Checkout (`/stripe/v1/checkout/sessions` and a Pay / Cancel page), used through `BILLING_STRIPE_API_BASE`.

### Screens
- **Restaurant — Plan page → Billing:**
  - paid until, invoices, and how to pay (`BILLING_PAY_INSTRUCTIONS`);
  - **I've paid** (owner): amount, method and reference, saved as a pending payment;
  - printable A4 invoice at `/admin/plan/invoice/[id]`.
- **Portal → Billing:**
  - Run billing now;
  - one-off invoice, or "next plan period" now;
  - **Payments to check** (confirm or reject);
  - invoice list (open / overdue / paid / void), with record payment and void;
  - printable invoice at `/platform/invoice/[id]`.
- **Portal → Restaurants:** a "Paid until" date for each restaurant, which can be edited.
- **Invoice heading:** `BILLING_COMPANY` and `BILLING_ADDRESS`.
- **APIs:**
  - `/api/platform/invoices`, `/api/platform/invoices/[id]`, `/api/platform/invoices/[id]/payments`, `/api/platform/payments/[id]`, `/api/platform/billing/run` (portal);
  - `POST /api/admin/billing` (owner reports a payment).

## Platform separation (Phase 5 steps 1–2, migration 028)

### Platform users and restaurant staff are different people
- A database rule (`keep_platform_separate()`) refuses to:
  - add a platform user (`platform_admins`) as a restaurant's staff member;
  - make a restaurant staff member a platform user.
- The only exception is the temporary support-login row (`staff.support_until`).
- Overlaps that already existed are not changed; the query at the end of 028 lists them.
- Restaurant sub-domains are matched without caring about capitals (unique `lower(slug)`).

### The portal's own address: `PLATFORM_HOST` (e.g. `admin.itechouse.com`)
- **When set:**
  - the portal (`/platform`, `/api/platform`) only opens on that address, and restaurant addresses return 404 for it;
  - the platform address shows nothing else: pages redirect to `/platform` and other APIs return 404. Exceptions: `/api/billing/*` (payment webhooks) and `/api/cron/*`;
  - its own sign-in is at **`/platform/login`**, which signs restaurant staff straight back out ("isn't a platform user");
  - sessions are per address, so a platform session and a restaurant session are never the same cookie;
  - a platform user who signs in at a restaurant address is sent to the portal.
- **When empty** (one-address installs, development), everything works as before on any address.
- Helpers: `src/lib/platform-host.ts`.

### Support login across addresses
- With `PLATFORM_HOST` set, **Log in** makes a one-time sign-in link (Supabase `generateLink` → `verifyOtp`) for the restaurant's own address. That address is chosen in this order:
  1. its custom domain;
  2. `DEFAULT_RESTAURANT_URL` for the original install;
  3. `<slug>.<PLATFORM_DOMAIN>`.
- `/api/support/enter` signs the admin in there, only while their support login is running.
- **End support login** (`/api/admin/support/end`) removes the support login, signs out of the restaurant address, and returns to the portal, where the admin is still signed in.
- In the portal, "Go back to it" makes a new link (`/api/platform/support/resume`).
- An expired support login is sent to the portal's address.

### Two apps from one code base: `APP_ROLE` (Phase 5 step 3)
- **`APP_ROLE=all`** (default): restaurants and the portal in one deployment. With `PLATFORM_HOST` set, the portal opens only on that address.
- **`APP_ROLE=platform`:** only the portal, on any address the project has.
  - Other pages go to `/platform`; restaurant APIs and `/api/support/enter` return 404.
  - It runs the billing job (`/api/cron/billing`) and invoice payment webhooks (`/api/billing/*`).
  - Restaurants' daily summaries return 404 here.
- **`APP_ROLE=restaurants`:** never the portal.
  - `/platform` pages go to `PLATFORM_HOST`, and portal APIs return 404.
  - The billing job and invoice webhooks return 404, because they belong to the platform app.
- Both projects use the same `vercel.json`. Each one simply refuses the job that isn't its own, so each job runs once.
- On the platform address, webhooks and jobs pass through without looking up a restaurant.

**Setting up the two Vercel projects** (same GitHub repo and branch):

| | Restaurants project (existing) | Platform project (new) |
|---|---|---|
| Domains | restaurant addresses, `*.itechouse.com`, custom domains | `admin.itechouse.com` |
| `APP_ROLE` | `restaurants` | `platform` |
| `PLATFORM_HOST` | `admin.itechouse.com` | `admin.itechouse.com` |
| `PLATFORM_DOMAIN`, `DEFAULT_RESTAURANT_URL` | same | same (support logins need the restaurant addresses) |
| Supabase keys | same | same |
| `CRON_SECRET` | yes | yes |
| Customer payments, WhatsApp, maps | yes | — |
| `BILLING_*` (invoices, card, emails), `RESEND_API_KEY` | — | yes |

Steps:
1. In Vercel, **Add New → Project**, import the same repo, and choose the `uat` (or `main`) branch.
2. Add the platform project's settings from the table, then add the domain `admin.itechouse.com` to it.
3. Set `APP_ROLE=restaurants` and `PLATFORM_HOST` on the existing project, and redeploy both.
4. Point the billing card provider's webhook at `https://admin.itechouse.com/api/billing/webhook`.

### Setting it up (one deployment)
1. Add a domain for the portal in Vercel (e.g. `admin.itechouse.com`) and set `PLATFORM_HOST` to it.
2. Optional: set `DEFAULT_RESTAURANT_URL` (e.g. `https://the-burger-rack.vercel.app`) so support logins for the original restaurant open there.
3. Platform users then sign in at `https://admin.itechouse.com/platform/login`.

## Platform team and roles (Phase 5 step 4, migration 029)
- New `platform_admins` columns: `role`, `name`, `email`, `active`, `invited_by`, `last_seen_at`. Everyone who was already there became a super admin.
- `is_platform_admin()` only counts active people, and `currentPlatformAdmin()` returns `null` for switched-off people.

**Roles** (`src/lib/platform-roles.ts`). Everyone active can see the whole portal; the role decides what they can change:

| Role | Can change |
|---|---|
| Super admin | everything, including the **Team** tab |
| Admin | restaurants, plans, announcements, billing, support logins |
| Billing | invoices and payments |
| Support | support logins |
| Viewer | nothing (look only) |

- **APIs:** each write API checks with `platformCan(perm)` and answers 403 "Your platform role can't do this". The portal also hides or locks the controls a role can't use.

**Team tab** (super admins):
- **Add a person:**
  - email, name, role and a password (a new login is created with it, and the password is shown once to pass on);
  - an existing login keeps its own password;
  - restaurant staff logins are refused (migration 028).
- Change a role, switch someone off or on, or set a new password.
- You can't change your own role or switch yourself off, and there is always at least one active super admin.
- Switching someone off takes effect on their next click and ends any support login they have running.
- All changes go in the audit log.

**First super admin without SQL:** set `PLATFORM_SUPER_ADMINS=you@example.com`.
- On that login's first portal sign-in, it becomes a super admin. A restaurant staff login can't become one.
- Remove the setting afterwards, and keep Supabase **public sign-ups off** (Authentication → Providers → Email), so nobody can register that email themselves.

## Platform security (Phase 5 step 5, migration 030)

### The portal's own session
- A Supabase password session is **not enough** for `/platform` and `/api/platform`. They also need the `hk_platform` cookie.
- The cookie is HMAC-signed with `PLATFORM_SECRET` (falling back to the service key), is httpOnly, and is tied to the user.
- It's issued by `POST /api/platform/session` after the password, plus the authenticator code when two-step is on.
- The middleware checks it on every portal request. Without it, pages go to `/platform/login` and APIs get 401.
- **It ends after:**
  - `PLATFORM_SESSION_HOURS` (default 12) since sign-in; or
  - `PLATFORM_IDLE_MINUTES` (default 60) without activity. Activity moves the idle clock on, at most once a minute.
- Then the password (and code) are asked again, with an "ended" note on the sign-in page.
- **Sign out** clears the cookie and the Supabase session.
- Paths that work before the cookie exists: `/platform/login`, `/api/platform/me`, `/api/platform/session`, `/api/platform/mfa/enroll`, `/api/platform/mfa/confirm`.
- Code: `src/lib/platform-session.ts` (edge-safe) and `src/lib/platform-mfa.ts`.

### Two-step sign-in (authenticator app)
- Standard 6-digit, 30-second codes (TOTP), working with Google or Microsoft Authenticator, 1Password and similar apps.
- Secrets are stored AES-GCM encrypted in `platform_mfa`, which only the server can read. **Changing `PLATFORM_SECRET` makes everyone set two-step up again.**
- **`PLATFORM_REQUIRE_MFA`** (default **on**): someone without it must set it up at their next sign-in (QR code, then a code).
  - With `false` it's optional: "🔒 Set up two-step sign-in" in the portal header.
  - Once someone turns it on, every sign-in needs a code.
- Each code works once, and the step before or after is accepted for clock drift.
- Wrong codes are logged ("Sign-in code wrong"), and so are sign-ins.
- Replacing the app needs a signed-in portal session. A password alone can't do it.
- Lost phone: a super admin uses **Reset two-step** in the Team tab (not on their own row), and the person sets it up again at their next sign-in. The Team tab shows who has it on.

### Allowed addresses
- **`PLATFORM_ALLOWED_IPS`** (optional): e.g. `203.0.113.7, 10.0.0.0/8`, as exact IPv4 addresses or ranges.
- Only these reach the portal, including its sign-in page. Others get 403. Restaurant pages aren't affected.
- It uses the address the host reports (`x-real-ip` / `x-forwarded-for`, set by Vercel), so it's only reliable behind Vercel or a proxy that sets those headers.

## Tests

- `tests/e2e/40-tenant-isolation.test.js`: database security between two restaurants.
- `tests/e2e/50-tenant-routing.test.js`: the web address picks the restaurant; customer and staff screens stay separate.
- `tests/e2e/70-branches.test.js`:
  - customer branch choice, branch prices and sold-out dishes, branch-only delivery areas;
  - stock taken from the order's branch, a switched-off branch;
  - staff switcher and board filter, POS in a branch, a cook limited to one branch.
- `tests/e2e/80-branch-screens.test.js`:
  - adding a branch with its own hours;
  - per-branch price, foodpanda price and sold-out in Menu, and the list switch per branch;
  - stock and purchases per branch, "All branches" totals;
  - delivery area per branch, staff branches;
  - customers seeing the branch price.
- `tests/e2e/90-branch-reports.test.js`:
  - Sales for all branches with the By branch table, and for one branch;
  - search showing the branch;
  - day closing per branch (and refused for "All branches");
  - expenses per branch.
- `tests/e2e/100-plans.test.js`:
  - Plans editor in the portal, and moving a restaurant onto a plan;
  - locked screens redirect to the Plan page, with locks in the menu;
  - usage and the limit warning;
  - staff, branch and monthly order limits, and foodpanda without the feature;
  - deleting a plan only when it's unused.
- `tests/e2e/110-support-login.test.js`:
  - the reason is required; the admin works as owner, with the support bar showing;
  - the owner sees support is logged in, and it's not listed as staff or counted for the plan;
  - support login ended from the bar, ran out, or removed by the owner, each logged;
  - portal changes are logged with before and after values;
  - owners can't read the log; an admin who is also staff can't start a support login.
- `tests/e2e/120-usage-announcements.test.js`:
  - Usage tab: numbers match the database, a trial ending soon is flagged, 30-day chart;
  - announcements targeted by role and plan, scheduled, dismissed (counted in the portal), not dismissible, and ended;
  - staff can't publish announcements or read the table.
- `tests/e2e/130-billing.test.js`:
  - first invoice before the trial ends, and running billing twice doesn't repeat it;
  - overdue with the red bar;
  - "I've paid" rejected, then confirmed: paid, active again, and paid-until moved on;
  - one-off invoice → paused → Plan page only (a support login still works) → recorded payment unpauses it;
  - voided invoices;
  - access rules and the cron secret.
- `tests/e2e/140-billing-card.test.js`:
  - pay by card: cancel, then pay and return;
  - a webhook that only claims "paid" isn't trusted; a real webhook → paid; a missed webhook is caught by the daily job;
  - checkout for the balance only, no double payments, and no paying another restaurant's invoice.
- **All platform tests** run with `PLATFORM_HOST=admin.test.local`: `lib.js` provides `PLATFORM`, `platformLogin()`, and `HOSTS`, which maps `*.test.local` to this machine. `gateway.js` provides `generate_link` and `verify` for support hand-offs.
- `tests/e2e/60-platform-onboarding.test.js` also checks:
  - the portal only on its address, with its own sign-in;
  - staff refused there, and platform users sent there.
- `tests/e2e/110-support-login.test.js` also checks:
  - hand-off to the restaurant's own address with a one-time link; a made-up link fails;
  - ending signs out of the restaurant address;
  - the database refuses overlaps.
- `tests/e2e/170-platform-security.test.js`: starts copies with two-step required plus a 6-second idle limit (3205) and with an address list (3206), then checks:
  - setting up two-step: QR, wrong code, secret stored encrypted;
  - password-only sessions refused, codes working once, forged cookies refused;
  - resetting someone's two-step, idle time-out, allowed addresses.
- Other tests run with `PLATFORM_REQUIRE_MFA=false`.
- `tests/e2e/160-platform-team.test.js`:
  - first super admin from `PLATFORM_SUPER_ADMINS`;
  - adding people (new and existing logins, refusing restaurant staff);
  - what the billing, support and viewer roles can do, in the portal and the APIs;
  - role change, switching off (support login ended), new password, and no locking yourself out.
- `tests/e2e/150-app-roles.test.js`: starts a platform-only copy and a restaurants-only copy of the built app (ports 3201 and 3202), then checks:
  - what each one serves and refuses;
  - which one runs the billing job;
  - that each app's sign-in works;
  - support hand-off from the platform app.
- `tests/e2e/60-platform-onboarding.test.js`:
  - who can open the portal;
  - creating a restaurant (and the failure cases);
  - the new restaurant working at its own address;
  - suspend and reactivate.

## Steps

1. **Database:** tables, columns, security rules, per-restaurant order numbers (migration 020). ✅
2. **Restaurant from the web address + server code per restaurant:**
   - middleware, `requestDb`, the per-restaurant cron, and staff screens scoped;
   - reads and files locked down (migration 021). ✅
3. **Onboarding:** platform portal with restaurant list, "New restaurant" and status changes. ✅

**Phase 1 is complete.**

**Phase 2 — branches:**
1. Branch data, the customer branch picker, the staff branch switcher, boards and POS per branch, prices / availability / areas / stock per branch, and staff limited to branches (migration 022). ✅
2. Managing branches in the screens: Settings → Branches, per-branch price and sold-out in Menu, staff branches, delivery areas per branch, stock and purchases per branch. ✅
3. Reports per branch or combined: Sales 360 with a By branch table, day closing per branch, search, expenses and rider cash per branch. ✅

**Phase 2 is complete.**

**Phase 3 — rest of the portal:**
1. Plans and limits, page access per plan, a Plan page for restaurants, and plan management in the portal (migration 023). ✅
2. Log in as a restaurant (support login) and an audit log of portal actions (migration 024). ✅
3. Usage dashboard and announcements (migration 025). ✅ — Phase 3 complete.

**Phase 4 — billing:**
1. Invoices, manual and reported payments, overdue and pause, and a daily billing job (migration 026). ✅
2. Pay invoices online by card (migration 027). ✅ — Phase 4 complete.

**Phase 5 — platform separation and team:**
1. Database rule keeping platform users and staff apart (migration 028). ✅
2. Portal on its own address with its own sign-in, and support hand-off (`PLATFORM_HOST`). ✅
3. Deploy the portal as its own Vercel project (`APP_ROLE=platform` / `restaurants`). ✅
4. Team tab and roles: super admin, admin, billing, support, viewer (migration 029). ✅
5. Two-step sign-in, the portal's own time-limited session, and allowed addresses (migration 030). ✅ — Phase 5 complete.

**AI (see `docs/ai.md`):**
1. Paste-to-order in the POS, the plan feature `ai` and monthly limits (migration 031). ✅
2. Ask your business: owners' questions answered from their own data through read-only report tools. ✅

**Later phases:**
