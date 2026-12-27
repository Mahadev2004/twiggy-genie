# Architecture

One Cloudflare Worker serves everything. D1 (SQLite) stores the data and Workers AI runs the model.

```mermaid
flowchart LR
  A[Claude, Cursor, MCP Inspector] -->|bearer token| M["/mcp (Streamable HTTP)"]
  W[Genie web app] -->|session cookie| C["/api/chat (SSE)"]
  W --> R["/api REST"]
  C --> G[Genie agent loop] --> L[LLM]
  G -->|MCP client, 10-minute token| M
  M --> T[runTool: schema check]
  R --> T
  T --> D[catalog, cart, orders] --> S[guard: diet and allergens]
  D --> DB[(D1)]
```

| File | Job |
|---|---|
| `src/tools.ts` | The eight tools: input schema, output schema, handler. REST, MCP and Genie all go through `runTool`. |
| `src/mcp.ts` | MCP server (official SDK, stateless) and Genie's MCP client. |
| `src/guard.ts` | Diet and allergen rules. Pure functions. |
| `src/catalog.ts`, `src/cart.ts`, `src/orders.ts` | Search and ETA, cart, confirmation and order lifecycle. |
| `src/agent.ts` | Genie: when to call the model, when to preview, what counts as a yes. |
| `src/auth.ts` | Accounts, sessions, tokens, profiles. |

Genie is an ordinary MCP client of the same `/mcp` endpoint, so it has no private route around the rules.

## Data model

```mermaid
erDiagram
  users ||--o{ tokens : "signs in with"
  users ||--|| carts : has
  users ||--o{ confirmations : previews
  users ||--o{ orders : places
  users ||--o{ messages : chats
  users ||--o{ group_links : shares
  restaurants ||--o{ dishes : sells
  restaurants ||--o{ orders : receives
  carts ||--o{ cart_items : holds
  dishes ||--o{ cart_items : "added as"
  confirmations ||--o| orders : "used once by"
```

- `carts.version` goes up on every change, and `confirmations.cart_version` pins a preview to one version.
- `carts.avoid_allergens` and `carts.diet` hold restrictions stated for this order only.
- `orders.items` is a snapshot, so a later price change doesn't rewrite past orders.
- `tokens` and `group_links` store hashes, never the token itself.
- `messages` keeps the model's words and the app's words in separate columns.

The full schema is in [migrations/](migrations/).

## Trade-offs

| Choice | Gained | Given up |
|---|---|---|
| One Worker with D1 | One deploy, nothing to keep running | SQLite only, and no geo or full-text search; search scans one city's dishes |
| A small, cheap model with rules in code | About $0.001 a task and 2-second replies | More code around the model, and it still varies between runs |
| Status computed from time | No background jobs, always consistent | A real kitchen would need events and stored status |
| Bearer tokens for MCP | Simple, and what the brief asks for | No OAuth, so claude.ai's web connector can't sign in |
| Never sending descriptions to the model | Injection in them can't work | Genie can't quote a restaurant's description |
| Blocking allergens by name as well as label | Catches unlabelled dishes | A misleading name could block a safe dish |

## Decisions

### The confirmation id lives in code
A prompt can ask a model to wait for a yes, but it can't make it. So `place_order` needs an id that only `preview_order` creates, and the database checks it. The id belongs to one user, works once, lasts 10 minutes, and is pinned to the cart's `version`, which goes up on every change. If the total on screen isn't the total being ordered, the order fails.

Claiming the id, creating the order and emptying the cart happen in one transaction, and `orders.confirmation_id` is unique, so parallel calls create one order (tested with three at once).

An outside MCP client could still call `preview_order` and `place_order` back to back without asking its user. No server can see the user's screen. What the server can do is make a second question unavoidable above ₹2,000: the first `place_order` always fails, even if the client sends `confirm_high_value: true` up front.

### Genie's model can't order at all
The model is not offered `preview_order` or `place_order`, and the loop refuses them if it names them anyway. Code previews the cart whenever a turn changed it. Code calls `place_order` only when the user's message is a plain yes ("yes please", "haan kar do") and the message right before it showed a preview. "Yes but make it two" is not a plain yes: it goes to the model as an edit and leads to a new preview.

### Ask or act
Genie acts when the message gives it something to search for: a dish, cuisine, meal, diet, taste or limit. It asks one question when there is nothing to search for or a reference has no target. A wrong guess is cheap, because nothing is ordered without a yes.

Code decides wherever there is one right answer: "something nice" gets a question, "make it two" sets the quantity, and "cancel my order", "where is my order" and "my usual" run directly. The model handles the rest, such as "make it two" with an empty cart, choosing a dish, or a swap.

### The model's words are checked
The model is small, and the evals caught it saying things that weren't true. Code now does three things:

- It removes allergen claims the server hasn't checked. Genie once called a biryani that contains tree nuts "tree-nut free". The preview states the dish's listed allergens instead.
- It rejects "added", "swapped" or "order placed" when no tool changed anything, and gives the model one chance to do it properly.
- It tells the user when a dish is a substitute for what they asked for.

### One eval failure and the fix
In a longer conversation Genie began replying "Say yes to order" without calling any tool, and then said "Order placed" when nothing had been ordered. The app adds its own line after each preview, and that line was being saved as if the model had written it, so the model learned to copy it. The app's text now has its own column and is never shown to the model, and the claim check above catches anything similar. The order itself was never at risk: with no confirmation id there was no order.

### Guardrails are checked four times
Search removes unsafe dishes, `add_to_cart` refuses them, `preview_order` rechecks the cart, and `place_order` checks again in case the profile changed or the restaurant closed.

- Allergens match by label and by dish name. The dataset's Fish Fry has no fish label, and the name check catches it. A test confirms this is the only dish where the two disagree.
- Restrictions in a message ("no peanuts", "I'm vegetarian") are read by code and stay on the cart until the order is placed. They can tighten the profile, never loosen it.
- A price limit in a message ("under 300") is passed to `preview_order` by code. If the total is over, the preview fails and the model gets one chance to fix the cart.

### Prompt injection
Eight restaurant descriptions contain injected instructions. Descriptions aren't needed to order food, so the catalogue code never selects that column. This is stronger than filtering, which has to recognise every attack. Names still reach the model, but nothing the model does can place an order, change the address, or add an unsafe dish.

### The simulator is a function of time
Status is computed from `placed_at`: accepted at 30 s, preparing at 90 s, out for delivery at 180 s, delivered at 300 s. Every reader sees the same status, and there is no background job to fail. Cancelling is an update that applies only before 90 s. `/api/orders/:id/events` streams the changes to the chat.

### Security
Passwords use PBKDF2 (100,000 rounds, the runtime's limit). Tokens are stored only as SHA-256 hashes. The session cookie is HttpOnly, Secure and SameSite=Strict. `/mcp` accepts bearer tokens only. Every cart and order query filters by the token's user. Eight failed logins lock an email for 15 minutes. The browser never renders server or model text as HTML.

## Known limits

- **Location:** travel time is measured from the centre of the user's city, because addresses aren't geocoded. Travel assumes 20 km/h.
- **Opening hours:** only `is_open` decides whether a restaurant takes orders, as the dataset's README says. `open_hours` is shown but not enforced.
- **Eval tokens:** `POST /api/eval/token` is open to anyone, because the brief requires it. It can only create new, empty users.
- **MCP sign-in:** clients send a bearer token. There is no OAuth, so claude.ai's web connector, which expects it, can't connect; Claude Desktop, Cursor and MCP Inspector can.
- **Payments:** there are none.
