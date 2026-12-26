# Architecture

## The idea

One set of ordering rules, written once, in `Commerce` (`src/commerce.ts`). Every way into the system goes through it, so the rules cannot be bypassed by the interface:

```
 Genie web page ──► /api/chat ──► Genie agent ──┐ (MCP client over HTTP)
                                                ▼
 Claude / Cursor / any MCP client ───────────► /mcp  ──► MCP tools ─┐
                                                                    ▼
 Web page, scripts ──────────────► /api/* (REST) ──────────────►  Commerce ──► Store ──► Postgres
                                                                  (rules)      (carts, confirmations, orders)
                                      Users store ──► Postgres (accounts, tokens)
```

Genie does not have a private path to the data. It connects to `/mcp` with the user's own bearer token, exactly like an outside client, so what Genie can do is what the MCP tools allow.

## Components

| File | Responsibility |
|---|---|
| `src/domain.ts` | Types and pure rules: diet check, allergen check, ETA, opening hours, allergen and city name normalisation |
| `src/commerce.ts` | The service: search, menus, cart, preview, place, track, cancel, usual order. All guardrails |
| `src/store.ts` | Storage for carts, confirmations and orders. In-memory (tests, `MEMORY=1`) and Postgres, behind one interface |
| `src/users.ts` | Accounts and tokens (scrypt password hashes, hashed tokens) |
| `src/db.ts` | Postgres pool that retries when it cannot connect |
| `src/mcp.ts` | MCP tools with typed input and output schemas. Thin: each tool calls `Commerce` |
| `src/rest.ts` | REST routes, validation, auth, live tracking over server-sent events |
| `src/genie.ts` | The chat agent: tool loop, confirmation gate, honesty checks |
| `src/seed.ts` | Public demo logins for reviewers, created on start (fake data; `SEED_DEMO=0` turns it off) |
| `src/app.ts`, `src/server.ts` | Wiring and startup |
| `public/index.html` | The chat page (plain HTML and JavaScript, no build step) |
| `scripts/eval.ts` | The evaluation harness |
| `scripts/smoke.ts` | Reviewer-style checks against any running server |

## Data model (Postgres)

| Table | Columns | Notes |
|---|---|---|
| `accounts` | `user_id` (pk), `email` (unique, nullable), `password_hash`, `profile` (jsonb: diet, allergens, city, budget, address, lat, lng) | Accounts without an email are demo and test-token users |
| `tokens` | `token_hash` (pk), `user_id` (fk), `created_at` | Only the SHA-256 of a token is stored; tokens expire after 30 days |
| `carts` | `user_id` (pk), `lines` (jsonb) | One cart per user |
| `confirmations` | `id` (pk), `user_id`, `hash`, `expires` | Created by `preview_order`, deleted when used |
| `orders` | `id` (pk), `user_id`, `total`, `lines` (jsonb), `at`, `cancelled` | Indexed by user |

The restaurant and dish catalogue is loaded from the dataset files at start-up and held in memory; it is read-only. Order status is not stored: it is computed from the time since `at` (one stage per minute), so it survives restarts and needs no background job. `carts`, `confirmations` and `orders` hold a user id but no foreign key to `accounts`; the stores are deliberately independent so the commerce service can run without the accounts module.

## The order flow

1. The user asks for food. The agent calls `search_dishes` (filters: price, spice, ETA, cuisine, veg or non-veg, dish name). Results are already filtered for the user's diet, allergens, city and open restaurants.
2. `add_to_cart` re-checks the dish against the user's profile, the restaurant's state and the cart (one restaurant per cart).
3. `preview_order` re-checks the whole cart, stores a confirmation (user, hash of the cart, expiry five minutes) and returns its id and whether a second approval is needed.
4. Genie shows the cart, written by the server from tool data, and waits.
5. The user's next message is checked in code: only a short, exact "yes" (English or Hindi, typed or spoken) confirms. Anything else drops the pending confirmation.
6. The server calls `place_order` itself. `Commerce.place` checks that the confirmation exists, belongs to this user, has not expired, and still matches the cart; that approval was given if the total is above ₹2,000 or over budget; then deletes the confirmation in one atomic statement (`delete ... returning`) before creating the order. Of two simultaneous requests, only one can get the confirmation.
7. The page opens the live status stream for the new order.

## Where each guardrail is enforced

| Risk | Defence | Why it is in this layer |
|---|---|---|
| Unsafe dish (allergen or diet) | `Commerce` re-checks at add, preview and place, and search never returns such dishes | The profile can change between steps, and clients other than Genie call the same service |
| Placing without consent | The model has no `place_order` tool; only the server calls it, after an exact "yes" | A prompt cannot guarantee a model never orders |
| Stale or forged confirmation | Single-use, user-bound, five-minute, bound to a hash of the cart | Any cart edit, other user or reuse is rejected |
| Large or over-budget order | `place_order` needs `approved: true`; Genie sets it only after a second "yes" | Server-side refusal, whatever the client says |
| Prompt injection in restaurant data | Descriptions are never returned by any tool (tested against the six injected ones) | The model cannot be tricked by text it never receives. Dish names and other fields are treated as plain data |
| Model claims an order that does not exist | A reply saying an order was just placed is replaced with the truth, because only the server can place one | Caught in code after a real incident during testing |
| Model forgets or fakes the cart preview | After a turn that changed the cart with no preview, the server calls `preview_order` itself and shows its own text, so a "yes" always has a real confirmation behind it | Seen on the live site: the model wrote a preview in its own words without calling the tool |
| Model asks needless budget questions or returns nothing | The server pushes back once, and retries empty replies twice | Reliability of the agent, found through the evals |
| Cross-user access | Every query is keyed by the authenticated user; orders and confirmations of other users answer "not found" | Tested with two users |

## Decisions and trade-offs

- **Stateless MCP server.** Each request builds a fresh server and transport; no session state, so it scales and restarts cleanly. The cost is that the server cannot ask the user questions mid-request (MCP elicitation), so the second approval for large orders is a flag. Genie sets it only after a real second "yes".
- **Status computed from time, not a worker.** Simpler and restart-proof. The cost is that statuses cannot be influenced by restaurants; fine for a simulator.
- **Opening hours off by default.** The dataset has both an `is_open` flag and opening hours. Orders depend on the flag, so results do not change with the time of day a client happens to test at. `ENFORCE_HOURS=true` turns hours on.
- **Tolerant inputs, strict checks.** Allergen and city names are normalised on the way in ("peanuts", "Bangalore"). "Nuts" blocks both peanut and tree nut. Unknown allergen words are kept as typed. Checks themselves are exact.
- **A direct dish search.** Finding food through restaurants and menus took many steps and confused the model (a ₹742 cart for a ₹300 request). `search_dishes` made the common path three calls.
- **No framework for the page.** One HTML file with no build step, served by the same process, so there is one thing to deploy.
- **Postgres retries.** The pool retries only when it could not connect (the statement never ran), never mid-statement, so a retry cannot repeat a write.

## Security notes

Passwords are hashed with scrypt and a random salt; login does the same work whether or not the email exists. Tokens are random 256-bit values, stored only as hashes, expire after 30 days and can be revoked on logout. Sign-up and login are rate-limited per address. Inputs are validated with schemas. A failing database returns a 503 instead of crashing the server. Secrets live in environment variables; `.env` is not committed.

## Scaling limits and next steps

- Genie's conversation history is in memory: one instance, or sticky routing. Moving it into Postgres would remove the limit.
- Single-restaurant carts and one delivery address per account.
- The model's final reply is not streamed token by token; adding streaming means handling partial tool calls from the provider.
- Group orders from a shared link are the natural next feature. The open design question is whose allergies apply: each item should pass the guest's profile and the account holder's.
