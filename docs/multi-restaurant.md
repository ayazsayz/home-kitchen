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

`restaurant_id` defaults to `current_restaurant_id()`: the signed-in staff member's restaurant, otherwise the default restaurant. This keeps today's single-restaurant app working with no code change. From step 3, the server passes `restaurant_id` and `branch_id` explicitly, and the default only remains as a safety net.

## Steps

1. **Database** (this step): tables, columns, rules, per-restaurant numbering. The Burger Rack becomes restaurant #1.
2. **Pick the restaurant from the web address:** `slug.<platform domain>` or a custom domain, resolved in middleware. The default restaurant serves today's domain.
3. **Server code passes `restaurant_id`:** every API route using the service role (which bypasses the rules) filters and inserts by the request's restaurant. Settings are read per restaurant, not `id = 1`. Photo storage paths get a restaurant folder.
4. **Onboarding:** a script / portal action that creates a restaurant, its main branch, settings and an owner login.

Then Phase 2 (branches in the screens), Phase 3 (platform portal), Phase 4 (billing).
