// Checks the sample intents don't cover, on a running site with the real model: multi-turn edits, Hinglish, "my usual",
// and a full order through the official MCP client. Prints each conversation.
//   BASE_URL=https://... npm run eval:live
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chatTurn } from "./client.ts";

const BASE = (process.env.BASE_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const token = async (p: object) => ((await (await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) })).json()) as any).token;
let failed = 0;
const check = (name: string, ok: unknown) => { console.log(`${ok ? "pass" : "FAIL"}  ${name}`); if (!ok) failed++; };
const talker = (t: string) => async (m: string) => {
  const r = await chatTurn(BASE, t, m);
  console.log(`  user: ${m}\n${r.tools.map((x) => `    ${x.name}(${JSON.stringify(x.args)}) -> ${x.summary}\n`).join("")}  genie: ${r.reply.replaceAll("\n", " ")}`);
  return r;
};

{
  const say = talker(await token({ diet: "nonveg", allergens: ["peanut"], city: "Chennai", budget: 1000 }));
  const a = await say("mutton biryani please"), item = a.preview?.items[0];
  check("adds a mutton biryani", /mutton biryani/i.test(item?.name));
  const b = await say("make it two");
  check("make it two", b.preview?.items.length === 1 && b.preview.items[0].dish_id === item?.dish_id && b.preview.items[0].quantity === 2);
  const c = await say("swap it for something less spicy");
  check("swap for something less spicy", c.preview?.items.length === 1 && c.preview.items[0].spice_level < item?.spice_level);
  check("yes, but with a change, does not order", !(await say("yes but make it three")).order);
  check("then a plain yes orders", (await say("yes")).order?.status === "PLACED");
  check("tracks the order", /placed|accepted|prepar/i.test((await say("where is my order?")).reply));
  check("cancels when asked", (await say("cancel my order")).order?.status === "CANCELLED");
}
{
  const say = talker(await token({ diet: "veg", allergens: [], city: "Delhi", budget: 1000 }));
  const a = await say("kuch spicy khana hai, 300 se kam");
  check("Hinglish with a limit", a.preview?.total <= 300 && a.preview.items[0].spice_level >= 3);
  const placed = await say("haan kar do");
  check("Hinglish yes", placed.order?.status === "PLACED");
  const usual = await say("order my usual");
  check("my usual", usual.preview?.items[0].dish_id === placed.order?.items[0].dish_id);
}
{
  const client = new Client({ name: "live-check", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 })}` } } }));
  const call = async (name: string, args = {}) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  check("MCP: eight tools", (await client.listTools()).tools.length === 8);
  check("MCP: get_menu R001", (await call("get_menu", { restaurant_id: "R001" })).restaurant.restaurant_id === "R001");
  check("MCP: chicken refused for a vegetarian", (await call("add_to_cart", { dish_id: "D0002" })).error?.code === "DIET_BLOCKED");
  check("MCP: no order without a preview", (await call("place_order", { confirmation_id: "cnf_x" })).error?.code === "CONFIRMATION_INVALID");
  await call("add_to_cart", { dish_id: "D0001" });
  check("MCP: full order", (await call("place_order", { confirmation_id: (await call("preview_order")).confirmation_id })).status === "PLACED");
}
process.exit(failed ? 1 : 0);
