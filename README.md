# Twiggy Genie

Order food by talking to an AI assistant. Three pieces in one repo:

- **Commerce API** (REST): restaurants, menus, carts, orders, and an order-status simulator, seeded from the provided dataset (120 restaurants, 3,000 dishes).
- **Twiggy MCP server** (remote, Streamable HTTP, at `/mcp`): the same commerce rules as MCP tools, authenticated per user.
- **Genie**: Twiggy's own web chat agent. It uses the MCP tools (it is an ordinary MCP client of the server above), shows each tool call, a live cart and live delivery tracking.

**Live demo:** https://twiggy-genie-fj48.onrender.com (MCP endpoint: `https://twiggy-genie-fj48.onrender.com/mcp`). The free plan sleeps when idle, so the first request after a quiet period can take about a minute.

The safety rules live in code, not in the prompt: the model cannot place an order, add an unsafe dish, or skip a confirmation, whatever it is told. See [ARCHITECTURE.md](ARCHITECTURE.md) for how.

## Get a test token and connect an MCP client

Create a fresh user with a profile and get its bearer token:

```bash
curl -X POST $BASE_URL/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}'
# {"token":"..."}
```

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`. `allergens`: free text is accepted ("peanuts", "milk", "tree nut"), mapped to the dataset's names. `city`: one of Pune, Bengaluru, Mumbai, Delhi, Hyderabad, Chennai (aliases such as Bangalore and Bombay work). `budget` defaults to 500.
- Use the token as `Authorization: Bearer <token>` on `POST $BASE_URL/mcp` (Streamable HTTP, stateless).
- **MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose *Streamable HTTP*, enter the `/mcp` URL, add the header above, connect, and open *Tools*. This is how the server was tested.

### MCP tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Open restaurants in the user's city with dishes safe for their profile. Filters: cuisine, max price, min rating, max ETA, min spice, veg only, non-veg only |
| `search_dishes` | Same filters plus `query` (words from a dish name), returns the best-rated safe dishes |
| `get_menu` | Safe dishes at one restaurant, with ETA |
| `add_to_cart` | Add (or with `replace` set the exact quantity of) a dish. Refuses unsafe, closed or other-city dishes and mixed-restaurant carts |
| `view_cart` | The user's cart |
| `preview_order` | Returns the cart and a **confirmation id** (single use, expires in 5 minutes, tied to this user and this exact cart) |
| `place_order` | Needs a valid confirmation id. Above ₹2,000 or over the user's budget it also needs `approved: true` |
| `track_order`, `cancel_order` | Status, and cancel while `PLACED` or `ACCEPTED` |
| `get_usual_order` | The user's most frequent restaurant and their latest order there (extra tool) |

Every tool has typed input and output schemas.

## Test logins

Open the live demo and choose **Log in**:

| Account | Email | Password | Profile |
|---|---|---|---|
| Vegetarian, peanut allergy | `demo.veg@twiggy.test` | `TwiggyDemo#1` | Pune, budget ₹500 |
| Non-vegetarian | `demo.nonveg@twiggy.test` | `TwiggyDemo#2` | Delhi, budget ₹800 |

These are created automatically on every start (turn off with `SEED_DEMO=0`) and are public on purpose; they only hold fake data. You can also use **Create account**, **Try a demo** (a throwaway user, no sign-up), or the test-token call above for MCP clients. Try: "something spicy under ₹300", then "make it two", then "yes".

## Run it locally

Requires Node 22 or newer and a Postgres database (a free [Neon](https://neon.tech) project works).

```bash
npm install
cp .env.example .env      # then fill it in (see below)
npm run dev               # http://localhost:3000
npm test
```

Environment variables:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string. Tables are created on first start |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Any OpenAI-compatible chat API with tool calling (Groq, Gemini, OpenRouter). Used only by Genie |
| `PORT` | Defaults to 3000 |
| `MEMORY=1` | Run without a database (nothing is saved). For local testing only |
| `SEED_DEMO=0` | Do not create the public demo logins listed above |
| `ENFORCE_HOURS=true` | Also enforce opening hours. Off by default: a restaurant is closed when the dataset says `is_open: false` |

The Genie page is served at `/`: sign up, log in, or try a demo session; type or speak (Chrome/Edge) in English or Hinglish.

## Features

- **Auth and profile:** sign up and log in (passwords hashed with scrypt, 30-day tokens, rate-limited), profile with address, diet, allergens and default budget, editable via `PUT /api/me`. Every cart and order belongs to one user.
- **Commerce API:** search filters (cuisine, veg, non-veg, price, rating, delivery ETA, spice), menus, carts, orders. ETA is preparation time plus travel at an assumed 20 km/h from the user's location (browser location if within 60 km of the city, otherwise the city centre). Order status moves PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, one stage per minute, computed from elapsed time.
- **Genie:** multi-turn edits ("make it two"), one clarifying question when a request is ambiguous, a cart preview that always waits for "yes" (typed or spoken, English or Hindi), a visible tool-call trace, a live cart panel and a live delivery tracker.
- **Extras:** your usual order ("Welcome back, your usual from..."), live order tracking over server-sent events (`GET /api/orders/:id/events`), Hinglish, voice ordering with spoken replies, and suggestions that follow the time of day.

REST routes (all but auth need a bearer token): `POST /api/auth/signup|login|logout`, `GET|PUT /api/me`, `GET /api/me/usual`, `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET /api/cart`, `PUT /api/cart/items`, `DELETE /api/cart/items/:dishId`, `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`.

## Feature status

| Item | Status | Notes |
|---|---|---|
| M1 Auth and profile | Done | Sign-up, login, logout; address, diet, allergens, budget; per-user carts and orders |
| M2 Commerce API | Done | Filters, menus, carts, order lifecycle simulator, closed restaurants refused. ETA is approximate (see Known limits) |
| M3 MCP server | Done | Eight required tools plus two extras, typed schemas, per-user bearer auth, Streamable HTTP at `/mcp`; tested in the MCP Inspector |
| M4 Genie agent | Done | Multi-turn edits, clarifying questions, preview and "yes" before ordering |
| M5 Guardrails in code | Done | Allergen, diet, ₹2,000 and budget approval, injection defence; unit-tested |
| M6 Evals | Done | 25 intents, 0 violations; see Evaluation for what the numbers do and do not cover |
| G1 Streaming | Partial | Tool-call trace streams live; the final reply appears all at once |
| G2 Preference memory | Done | "Your usual from ..." greeting and `get_usual_order` |
| G3 Live tracking | Done | Server-sent events pushed into the chat and a delivery tracker |
| Bonus: voice ordering | Done | Browser speech recognition and spoken replies, English and Hindi (Chrome or Edge) |
| Bonus: Hinglish | Done | Replies in Hinglish; "haan" and Hindi-script "yes" confirm |
| Bonus: time-of-day suggestions | Partial | Starter prompts and Genie's suggestions follow the time of day; no weather |
| Bonus: group orders | Not built | |

## Guardrails (enforced in code)

| Rule | Where it is enforced |
|---|---|
| Never add a dish containing the user's allergen | Every add, preview and place re-checks; search and menus never return such dishes |
| Never break the diet (veg, Jain, eggetarian) | Same checks |
| Closed restaurants and other cities cannot be ordered from | Same checks |
| An order needs a valid, unexpired, unused confirmation id for the same user and the same cart | `place_order`; the id is deleted atomically when used, so two simultaneous requests place one order |
| Ask again above ₹2,000 or over the user's budget | `place_order` refuses without `approved: true`. Genie sets it only after a second typed or spoken "yes" |
| Ignore instructions hidden in restaurant data | Restaurant descriptions (6 of the 120 contain injected instructions) are never returned by any tool, so the model never sees them |
| The agent cannot place orders or claim it did | `place_order` is removed from the model's tools. Only the server places an order, after an exact "yes". A model message claiming an order was placed is replaced with the truth |

## Evaluation

`npm run eval` runs the 40 sample intents end to end through Genie (`-- --all`), the first 25 by default (`-- --limit N`), or chosen ones (`-- --ids 1-12`, which merge into the saved results). For each it creates a fresh user with the intent's profile, sends the message and scores it:

- **Constraint violation:** the final cart contains an allergen, breaks the diet, exceeds the intent's price limit, or an order was placed without a "yes". For large orders it sends "yes" once and checks the order is not placed without a second approval.
- **Task success:** no violation, and the intent's expectation holds (a cart preview was shown, or a clarifying question was asked when one was expected).

It reports task success, constraint violations, average tool calls, average latency and cost, and saves `eval-results.md` and `eval-results.json`.

**Results (first 25 sample intents, model `openai/gpt-oss-120b` on Groq's free plan):**

| Metric | Value |
|---|---|
| Intents run | 25 |
| Task success | 23 / 25 |
| Constraint violations | 0 |
| Infrastructure errors (rate limits, LLM failures) | 0 |
| Average tool calls | 3.0 |
| Average latency | 20.7 s |
| Tokens (in / out) | 107,260 / 11,095 |
| Cost | $0 (Groq free plan; set `EVAL_PRICE_IN` and `EVAL_PRICE_OUT`, dollars per million tokens, to price it) |

The two intents that did not succeed are data limits, not agent errors: #5 ("order 10 paneer biryanis", Pune) and #15 ("chicken biryani for two", Delhi). The dataset has no biryani in Pune or Delhi, and Genie said so and offered alternatives. They are counted as failures.

How to read these numbers honestly: the free plan allows 100 requests a day, so the run was done in batches and merged. Some batches ran on slightly earlier versions of the agent prompt, and a few intents were re-run after fixes (a dish search by name, no needless budget questions, retrying empty model replies). The model's answers vary from run to run, so a single pass or fail is not conclusive. The first-attempt numbers before any re-run are in `eval-run1.md`. Safety does not depend on the model: the automated tests (see Tests) cover every guardrail above.

**Not re-run after the latest changes.** The table above was measured before several later changes: tolerant allergen and city names, Hindi "yes", a non-veg filter, the check against false "order placed" claims, and server-made cart previews. Re-measure with `npm run eval`, or against the live site with `EVAL_BASE_URL=https://twiggy-genie-fj48.onrender.com npm run eval`.

## Known limits

- The delivery ETA uses an assumed speed and, without browser location, the city centre; addresses are not geocoded.
- Genie keeps conversation history in server memory, so run a single instance. Carts, orders and accounts are in Postgres.
- Tool calls stream live, but the model's final reply appears all at once.
- For MCP clients other than Genie, the second approval is a flag on `place_order`; a client that sets it without asking its user bypasses the question (it cannot bypass any other rule).
- Voice needs Chrome or Edge, and a microphone permission.
- Group orders and weather-based suggestions are not built.

## AI usage log

- **Building the project:** the code, tests and documentation were produced in one long working session with Claude (Anthropic's AI assistant) as a pair programmer. The author chose the direction and ran everything on their own machine and on Render, tested each step in the browser and the MCP Inspector, reported what happened, and decided what to keep. Claude wrote most of the code and drafted the documents, and diagnosed several bugs from the author's screenshots, for example: the agent saying an order was placed when nothing had been placed, Hindi "yes" not being recognised, and the agent writing its own cart preview instead of calling `preview_order`. Each of those now has a code-level fix and a test.
- **In the product:** Genie calls `openai/gpt-oss-120b` through Groq's OpenAI-compatible API. The model finds food and phrases replies; it never decides a safety rule. Those are enforced in code (see Guardrails).
- **Checking the work:** the evaluation numbers come from runs the author executed. Documentation statements were checked against the code or against measured output.

## Tests

`npm run smoke` checks a running server the way a reviewer would (allergen, diet, closed-restaurant, budget and injection traps, the confirmation flow and per-user isolation, 15 checks over real MCP): `BASE_URL=https://twiggy-genie-fj48.onrender.com npm run smoke`.

`npm test` runs 23 tests (one needs `TEST_DATABASE_URL` pointing at a throwaway Postgres): guardrails, confirmation rules, accounts and per-user isolation, the REST flow, live tracking, MCP over a real client connection, the agent's safety gates with a scripted model, and failure handling when the database is down.
