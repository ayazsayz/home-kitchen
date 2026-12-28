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

## Tests
- `tests/e2e/gateway.js` has a stand-in Claude API at `/anthropic/v1/messages`. It reads the menu from the prompt and matches names in plain text. `/anthropic/_calls` lists the requests it received.
- `tests/e2e/180-ai-paste-order.test.js` checks:
  - dishes, options, deal picks, notes and customer read from a full message;
  - unmatched food listed for staff;
  - totals priced from the menu;
  - the picker opening for a missing required option;
  - made-up dish or option ids rejected by the server;
  - requests logged;
  - the plan feature and the monthly limit enforced.
