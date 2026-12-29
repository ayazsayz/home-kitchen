# AI features

AI runs through the **Claude API**, on the server only. The key never reaches a browser.

## Setup
| Setting | |
|---|---|
| `ANTHROPIC_API_KEY` | The platform's key. Empty = every AI feature is switched off and its buttons are hidden. |
| `AI_MODEL_FAST` | Everyday tasks such as paste-to-order. Default `claude-haiku-5-5`. |
| `AI_MODEL_SMART` | Analysis. Default `claude-sonnet-5-5`. |
| `AI_API_BASE` | Tests only, pointing at a stand-in API. |

**Plans (migration 031):**
- AI is the plan feature **`ai`**. Business has it, and the Plans editor in the portal can add it to other plans.
- `plans.max_ai_month` limits AI requests per restaurant per calendar month (empty = unlimited; Business: 1000). It's edited in the portal as "AI requests / month".
- Without the feature, or over the limit, the API answers 403 with a clear message.

**Per restaurant, from the platform (migration 032):** Portal → Restaurants → the **AI** line under each restaurant's plan.
- **as plan / on / off** (`restaurants.ai_access`):
  - **on** gives AI even when the plan doesn't include it, e.g. a trial or a promotion;
  - **off** removes it even when the plan includes it.
- A **monthly limit** just for that restaurant (`restaurants.ai_limit`; empty = the plan's limit).
- The cell shows **requests this month / limit**. Changes are in the audit log.
- `effectiveFeatures()` applies the setting to the middleware lock, the staff menu and the POS button, and `aiBlocked()` applies it to the APIs.
- **When the server has no `ANTHROPIC_API_KEY`:**
  - **Ask AI** is hidden from the staff menu and the POS button stays hidden;
  - the portal shows a note that AI is off for every restaurant until it's set.

**Usage:** every request is a row in `ai_usage` (restaurant, user, feature, model, tokens, ok). Only the server can read or write it.

**Code:** `src/lib/ai.ts`:
- `claude()` makes the call;
- `toolInput()` reads structured output (forced tool use);
- `aiBlocked()` checks the plan and the limit;
- `logAi()` writes the usage row.

## Paste-to-order (POS)
1. On **New order**, staff click **✨ Paste a customer's message** and paste a WhatsApp, SMS or notes message. It can be English, Urdu, Roman Urdu or a mix, with typos.
2. `POST /api/admin/ai/parse-order` sends the model:
   - the message;
   - today's **available** dishes: names, prices, option choices and deal slots.

   No customer data from the database is sent.
3. The model answers with `fill_order`: dishes by id with quantity, option choice ids, deal picks and a note, plus customer name, phone, address, delivery or pickup, notes, and food it couldn't match.
4. **The server checks everything against the real menu** (`src/lib/ai-order.ts`):
   - unknown dishes are dropped;
   - option and deal picks go through `resolveOptions` / `resolveDeal`;
   - anything invalid, or a required option left out, comes back as "needs a choice".
5. Staff see a preview: dishes, options, notes, customer, and anything it couldn't match. Then **Add to the order**:
   - checked dishes go into the order at menu prices;
   - dishes needing a choice open their option or deal picker one after another;
   - empty customer fields are filled in, and dish notes plus message notes go in the order note.
6. Nothing is saved until staff place the order as usual.

## Ask your business (owners and managers)
- **✨ Ask AI** in the staff menu (`/admin/ask`) is for owners, and for managers who see every branch.
- Questions can be in English, Urdu or Roman Urdu, and follow-up questions keep the conversation (the last 6 turns are sent). Suggested questions get people started.
- `POST /api/admin/ai/ask` runs `askBusiness()` (`src/lib/ai-ask.ts`) with the smart model. The model answers by calling **read-only report tools** that the server runs on this restaurant's data only (up to 6 rounds):

| Tool | Returns |
|---|---|
| `sales_by` | orders and revenue for a range, by day, week, month, weekday, hour, channel, payment, order type, branch, dish or category (cancelled orders left out) |
| `dish_profit` | quantity, revenue, food cost, profit and margin per dish |
| `expenses_by` | expenses by category, month or vendor |
| `stock_status` | quantity, low level, low or not, and value per ingredient |
| `customers` | customer count, new vs returning, average orders each, top customers (**first names only**) |
| `reviews` | count, average rating, count per star, recent comments (no names) |

- **The model never sees raw tables, phone numbers, surnames or other restaurants.** Ranges are capped at a year.
- Answers use simple Markdown (bold, lists, small tables), rendered on the page.
- **Usage:** one `ai_usage` row (feature `ask`) per question, with the tokens of every round added up. The plan's monthly limit counts questions.
- Without the `ai` feature, `/admin/ask` opens the Plan page and the menu shows it locked.

## Tests
- `tests/e2e/gateway.js` has a stand-in Claude API at `/anthropic/v1/messages`. It reads the menu from the prompt and matches names in plain text. `/anthropic/_calls` lists the requests it received.
- `tests/e2e/200-ai-access.test.js` checks the platform's per-restaurant AI setting:
  - off despite the plan (refused, menu locked, logged);
  - on despite the plan (works, unlocked);
  - the restaurant's own limit, the requests/limit display, and going back to "as plan".
- `tests/e2e/190-ai-ask.test.js` checks:
  - answers from the restaurant's own orders, through the stand-in's tool round;
  - tables shown as tables;
  - follow-up questions carrying the conversation;
  - the smart model being used;
  - no phones or surnames sent;
  - one usage row per question;
  - signed-out visitors refused, and the plan feature enforced.
- `tests/e2e/180-ai-paste-order.test.js` checks:
  - dishes, options, deal picks, notes and customer read from a full message;
  - unmatched food listed for staff;
  - totals priced from the menu;
  - the picker opening for a missing required option;
  - made-up dish or option ids rejected by the server;
  - requests logged;
  - the plan feature and the monthly limit enforced.
