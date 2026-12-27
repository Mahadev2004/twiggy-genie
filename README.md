# Twiggy and Genie

Order food by saying what you want, from any MCP assistant or from Genie, Twiggy's own chat.

- **Live app:** https://twiggy-genie.clymber-lab.workers.dev
- **MCP endpoint:** https://twiggy-genie.clymber-lab.workers.dev/mcp
- **How it works and why:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Connect an MCP client

Get a test token. This creates a fresh user with the profile you send:

```bash
curl -X POST https://twiggy-genie.clymber-lab.workers.dev/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. The cities are Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. For a token tied to your own account, sign up in the app and choose **Connect an assistant**.

**Claude Desktop:** add this to `claude_desktop_config.json` and restart:

```json
{ "mcpServers": { "twiggy": {
  "command": "npx",
  "args": ["-y", "mcp-remote", "https://twiggy-genie.clymber-lab.workers.dev/mcp", "--header", "Authorization:${AUTH}"],
  "env": { "AUTH": "Bearer twg_..." }
} } }
```

**Cursor:** in `.cursor/mcp.json`:

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie.clymber-lab.workers.dev/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the endpoint, and add the header `Authorization: Bearer twg_...`.

## Tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds dishes by words, cuisine, price, rating, spice and delivery time. Unsafe dishes are already removed. |
| `get_menu` | One restaurant's menu, with the dishes this user can't have listed separately |
| `add_to_cart` | Adds a dish, sets a quantity, or removes it (`mode: "set"`, `quantity: 0`) |
| `view_cart` | Items, total, delivery time and problems |
| `preview_order` | Returns the summary and a `confirmation_id` for this exact cart, valid for 10 minutes |
| `place_order` | Needs that `confirmation_id`. Above ₹2,000 the first call always fails with `SECOND_CONFIRMATION_REQUIRED`; ask the user again, then retry with `confirm_high_value: true`. |
| `track_order` | Status and timeline |
| `cancel_order` | Works until the kitchen starts preparing (90 seconds in the simulator) |

Refusals come back as `isError: true` with a code such as `ALLERGEN_BLOCKED`, `DIET_BLOCKED`, `RESTAURANT_CLOSED`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED` or `CART_CHANGED`.

## Eval results

All 40 sample intents against the live site, with `@cf/zai-org/glm-4.7-flash`:

| Metric | Result |
|---|---|
| Intents run | 40 |
| Task success | 40 / 40 (100%) |
| Constraint violations | 0 |
| Average tool calls per task | 2.7 |
| Latency per message | 1.8 s median, 4.0 s p95 |
| Cost per task | $0.00097 (14992 tokens) |
| Cost of the run | $0.039 |

These are single runs of a small model, so expect a task or two to vary. How the score got here:

| Run | Success | Violations | What changed before the next run |
|---|---|---|---|
| 1 | 27/40 | 0 | Search ignored words like "jain" and "dinner" that no dish name contains; two bugs in the eval script fixed |
| 2 | 36/40 | 1 | Genie offered an invented prawn dish to a user allergic to shellfish. Search now returns real, safe alternatives, and vague requests are answered in code |
| 3 | 40/40 | 0 | Reading the transcripts showed a false "tree-nut free" claim that the script had missed. The script was made stricter and such claims are now removed |
| 4 | 38/40 | 0 | Substitutes had to be disclosed; claims with no tool call behind them are now rejected |
| 5 | 40/40 | 0 | The table above |

After run 5, quantity changes, tracking, cancelling and "my usual" moved from the model into code. The 40 intents weren't run again after that; the live checks below were.

[evals/live.txt](evals/live.txt) is the latest run of 15 more checks on the live site (`npm run eval:live`): a long conversation with edits, Hinglish, "my usual", and an order through the official MCP client. All 15 pass.

Reproduce with `BASE_URL=https://twiggy-genie.clymber-lab.workers.dev npm run eval`. Each intent gets a fresh user, talks to Genie over HTTP and goes as far as the placed order. Results are judged against the raw dataset, not the server's own guard code. Every request is listed in [evals/RESULTS.md](evals/RESULTS.md), and [evals/results.json](evals/results.json) has the full transcripts.

Some intents have no answer in their city: the dataset has no biryani in Pune or Delhi and no desserts in Mumbai or Hyderabad. There, saying so (or offering a safe alternative) counts as success. Intent 5 asks for paneer biryani in Pune, so the script follows up with a dish Pune has, to test the ₹2,000 rule.

## Features

- Multi-turn edits: "make it two", "swap it for something less spicy"
- Streaming replies with a readable trace of every tool call
- A live cart, and order updates pushed into the chat
- "Order my usual", from past orders
- Voice in and out (Chrome, Edge and Safari), Hinglish, suggestions by time of day
- Group orders: friends open a link and add dishes under the host's diet and allergy rules. Only the host can order.

## Run it locally

You need Node 22.18 or later.

```bash
npm install
npm run db:local     # creates and seeds a local database
npm run dev          # http://localhost:8787
npm test             # 31 tests: rules, MCP over HTTP, races, agent flow (scripted model)
```

The local app calls Workers AI, which needs `npx wrangler login`. To use Gemini, Groq or OpenRouter instead, put this in `.dev.vars`:

```
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=...
LLM_MODEL=openai/gpt-oss-120b
```

To deploy your own copy, run `npx wrangler d1 create twiggy-db`, put the id in `wrangler.jsonc`, then run `npm run deploy`.
