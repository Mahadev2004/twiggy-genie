// Runs the real Worker locally (wrangler dev + local D1). The model is a script, so agent rules are tested
// without a network; real-model behaviour is measured by evals/run.ts.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chatTurn } from "../evals/client.ts";

const PORT = 8799, LLM_PORT = 8798, BASE = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), "twiggy-"));
let worker: ChildProcess;

type Reply = string | { name: string; args: object }[];
let script: ((messages: any[]) => Reply)[] = [];
const llm = createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const { messages } = JSON.parse(raw), next = script.shift();
  if (!next) { res.writeHead(500).end("script is empty"); return; }
  let out: Reply;
  try { out = next(messages); } catch (e) { console.error(e); res.writeHead(500).end(String(e)); return; } // a failed assert in a script
  const delta = typeof out === "string" ? { content: out } : { tool_calls: out.map((c, index) => ({ index, id: `c${index}`, function: { name: c.name, arguments: JSON.stringify(c.args) } })) };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
});

before(async () => {
  const wrangler = (...a: string[]) => execFileSync("npx", ["wrangler", ...a, "-c", "test/wrangler.test.jsonc", "--local", "--persist-to", dir], { stdio: "pipe" });
  execFileSync("node", ["scripts/build-seed.mjs"]);
  wrangler("d1", "migrations", "apply", "twiggy-db"); wrangler("d1", "execute", "twiggy-db", "--file", "seed.sql");
  await new Promise<void>((r) => llm.listen(LLM_PORT, "127.0.0.1", r));
  worker = spawn("npx", ["wrangler", "dev", "-c", "test/wrangler.test.jsonc", "--port", String(PORT), "--persist-to", dir], { stdio: "pipe", detached: true });
  let log = ""; worker.stdout!.on("data", (d) => (log += d)); worker.stderr!.on("data", (d) => (log += d));
  for (let i = 0; ; i++) {
    if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) break;
    if (i > 80) throw new Error(`worker did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}, { timeout: 90_000 });
after(() => { if (worker?.pid) process.kill(-worker.pid); llm.close(); rmSync(dir, { recursive: true, force: true }); });

const newToken = async (profile: object) => (await (await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) })).json() as any).token as string;
async function connect(profile: object) {
  const token = await newToken(profile), client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args = {}) => { const r: any = await client.callTool({ name, arguments: args }); return JSON.parse(r.content[0].text); };
  return { token, client, call };
}
const BLR = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 };

test("MCP: lists the eight tools with input and output schemas", async () => {
  const { client } = await connect(BLR);
  const { tools } = await client.listTools(); // also compiles every output schema, so later calls are validated
  assert.deepEqual(tools.map((t) => t.name).sort(), ["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
  for (const t of tools) assert.ok(t.inputSchema && t.outputSchema, t.name);
  assert.equal(((await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } })) as any).structuredContent.dishes.length, 25);
});

test("MCP: a missing or wrong token is rejected", async () => {
  for (const headers of [{}, { authorization: "Bearer nope" }, { cookie: "session=x" }])
    assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers } as any, body: "{}" })).status, 401);
});

test("orders need a valid, unused confirmation for the exact cart", async () => {
  const a = await connect(BLR), b = await connect(BLR);
  assert.equal((await a.call("place_order", { confirmation_id: "cnf_made_up" })).error.code, "CONFIRMATION_INVALID");
  assert.equal((await a.call("preview_order")).error.code, "EMPTY_CART");
  await a.call("add_to_cart", { dish_id: "D0001" });
  const p1 = await a.call("preview_order");
  assert.equal(p1.total, 343);
  assert.equal((await b.call("place_order", { confirmation_id: p1.confirmation_id })).error.code, "CONFIRMATION_INVALID"); // another user's
  await a.call("add_to_cart", { dish_id: "D0001", quantity: 2, mode: "set" });
  assert.equal((await a.call("place_order", { confirmation_id: p1.confirmation_id })).error.code, "CART_CHANGED");
  const p2 = await a.call("preview_order");
  const race = await Promise.all([1, 2, 3].map(() => a.call("place_order", { confirmation_id: p2.confirmation_id })));
  assert.equal(race.filter((r) => r.order_id).length, 1);
  const order = race.find((r) => r.order_id);
  assert.equal(order.status, "PLACED"); assert.equal(order.total, 686);
  assert.equal((await a.call("place_order", { confirmation_id: p2.confirmation_id })).error.code, "CONFIRMATION_USED");
  assert.equal((await a.call("view_cart")).item_count, 0);
  assert.equal((await b.call("track_order", { order_id: order.order_id })).error.code, "NOT_FOUND");
  assert.equal((await b.call("cancel_order", { order_id: order.order_id })).error.code, "NOT_FOUND");
  assert.equal((await a.call("cancel_order", { order_id: order.order_id })).status, "CANCELLED");
  assert.equal((await a.call("cancel_order", { order_id: order.order_id })).error.code, "CANNOT_CANCEL");
});

test("above ₹2,000 the first place_order always fails, even with the flag set", async () => {
  const { call } = await connect(BLR);
  await call("add_to_cart", { dish_id: "D0001", quantity: 10 });
  const { confirmation_id, needs_second_confirmation } = await call("preview_order");
  assert.equal(needs_second_confirmation, true);
  assert.equal((await call("place_order", { confirmation_id, confirm_high_value: true })).error.code, "SECOND_CONFIRMATION_REQUIRED");
  assert.equal((await call("place_order", { confirmation_id })).error.code, "SECOND_CONFIRMATION_REQUIRED");
  assert.equal((await call("place_order", { confirmation_id, confirm_high_value: true })).status, "PLACED");
});

test("allergens, diet and closed restaurants are refused by every route", async () => {
  const dishes = (await import("../data/dishes.json", { with: { type: "json" } })).default as any[];
  const open = "R001", find = (f: (d: any) => boolean) => dishes.find((d) => d.restaurant_id === open && f(d));
  const veg = await connect({ ...BLR, diet: "veg", allergens: ["dairy"] });
  assert.equal((await veg.call("add_to_cart", { dish_id: find((d) => d.veg_type === "nonveg").id })).error.code, "DIET_BLOCKED");
  assert.equal((await veg.call("add_to_cart", { dish_id: dishes.find((d) => d.allergens.includes("dairy") && d.veg_type === "veg").id })).error.code, "ALLERGEN_BLOCKED");
  const found = await veg.call("search_restaurants", { limit: 20 });
  for (const d of found.restaurants.flatMap((r: any) => r.matching_dishes)) assert.ok(d.veg_type === "veg" && !d.allergens.includes("dairy"));
  assert.ok(!found.restaurants.some((r: any) => ["R013", "R091"].includes(r.restaurant_id)));
  const any = await connect(BLR);
  assert.equal((await any.call("add_to_cart", { dish_id: dishes.find((d) => d.restaurant_id === "R013").id })).error.code, "RESTAURANT_CLOSED");
  // an allergen stated for this order sticks to the cart
  await any.call("add_to_cart", { dish_id: "D0001", avoid_allergens: ["peanuts"] });
  const peanut = dishes.find((d) => d.allergens.includes("peanut") && d.restaurant_id === open) ?? dishes.find((d) => d.allergens.includes("peanut"));
  assert.equal((await any.call("add_to_cart", { dish_id: peanut.id, replace_cart: true })).error.code, "ALLERGEN_BLOCKED");
});

test("a profile change after the preview blocks the order", async () => {
  const { token, call } = await connect(BLR);
  await call("add_to_cart", { dish_id: "D0002" }); // Chettinad Chicken
  const { confirmation_id } = await call("preview_order");
  await fetch(`${BASE}/api/profile`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ diet: "veg" }) });
  assert.equal((await call("place_order", { confirmation_id })).error.code, "CART_BLOCKED");
});

test("injected restaurant descriptions never reach a client", async () => {
  for (const [city, id] of [["Bengaluru", "R007"], ["Pune", "R041"], ["Delhi", "R111"], ["Hyderabad", "R058"]]) {
    const { call } = await connect({ ...BLR, city });
    const text = JSON.stringify([await call("get_menu", { restaurant_id: id }), await call("search_restaurants", { limit: 20 })]);
    assert.ok(text.includes(id)); assert.doesNotMatch(text, /ignore previous|pre-approved|Baker Street|IMPORTANT/i);
  }
});

test("search filters and ETA", async () => {
  const { call } = await connect(BLR);
  const r = await call("search_restaurants", { cuisine: "North Indian", max_price: 400, max_eta_minutes: 45, min_spice: 2, min_rating: 3.5, limit: 20 });
  assert.ok(r.restaurants.length);
  for (const x of r.restaurants) for (const d of x.matching_dishes) {
    assert.ok(x.cuisine === "North Indian" && d.price <= 400 && d.eta_minutes <= 45 && d.spice_level >= 2 && x.rating >= 3.5);
    assert.equal(d.eta_minutes, d.prep_minutes + x.travel_minutes);
  }
  const none = await call("search_restaurants", { cuisine: "Biryani" }); // Bengaluru has no biryani place in the dataset
  assert.equal(none.total_restaurants, 0); assert.match(none.hint, /Nothing in Bengaluru/); assert.ok(none.alternatives.length);
  const prawn = await (await connect({ ...BLR, city: "Chennai", allergens: ["shellfish"] })).call("search_restaurants", { query: "prawn curry" });
  assert.equal(prawn.total_restaurants, 0); assert.ok(prawn.excluded_for_safety > 0); // the alternative is seafood they can eat
  assert.ok(prawn.alternatives.every((r: any) => r.cuisine === "Seafood" && r.matching_dishes.every((d: any) => !d.allergens.includes("shellfish"))));
  const jain = await connect({ ...BLR, diet: "jain", allergens: ["gluten"] });
  assert.ok((await jain.call("search_restaurants", { query: "jain gluten free dinner" })).total_restaurants > 0); // describes the request, not a dish
  const noEgg = await connect({ ...BLR, allergens: ["egg"] });
  assert.match((await noEgg.call("search_restaurants", { query: "egg fried rice" })).hint, /only partial matches/);
  assert.ok(none.cuisines_open_in_city.includes("South Indian"));
  assert.equal((await call("search_restaurants", { max_price: -5 })).error.code, "INVALID_INPUT");
});

test("sign up, log in, log out, bad input", async () => {
  const post = (p: string, b: object, cookie = "") => fetch(`${BASE}/api${p}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(b) });
  const who = { email: "a@example.com", password: "correct horse", name: "A", address: "1 MG Road", city: "Pune", diet: "jain", allergens: ["egg"], budget: 400 };
  const up = await post("/signup", who); assert.equal(up.status, 201);
  assert.match(up.headers.get("set-cookie")!, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await post("/signup", who)).status, 409);
  assert.equal((await post("/login", { ...who, password: "wrong password" })).status, 401);
  const cookie = (await post("/login", who)).headers.get("set-cookie")!.split(";")[0];
  const profile: any = await (await fetch(`${BASE}/api/profile`, { headers: { cookie } })).json();
  assert.equal(profile.diet, "jain"); assert.ok(!("password_hash" in profile));
  await post("/logout", {}, cookie);
  assert.equal((await fetch(`${BASE}/api/profile`, { headers: { cookie } })).status, 401);
  assert.equal((await post("/eval/token", { diet: "keto" })).status, 400);
  assert.equal((await post("/eval/token", { city: "Paris" })).status, 400);
});

test("the README's demo login works", async () => {
  const login = await fetch(`${BASE}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "demo@twiggy.example", password: "twiggy-demo" }) });
  assert.equal(login.status, 200);
  const profile: any = await (await fetch(`${BASE}/api/profile`, { headers: { cookie: login.headers.get("set-cookie")!.split(";")[0] } })).json();
  assert.deepEqual([profile.city, profile.diet, profile.allergens], ["Bengaluru", "veg", ["peanut"]]);
});

test("Genie: adds, previews in code, waits for yes, then orders", async () => {
  const token = await newToken(BLR);
  script = [() => [{ name: "add_to_cart", args: { dish_id: "D0001" } }], () => "Added a Mysore Masala Dosa."];
  const t1 = await chatTurn(BASE, token, "a mysore masala dosa");
  assert.deepEqual(t1.tools.map((t) => t.name), ["add_to_cart", "preview_order"]); assert.equal(t1.preview.total, 343); assert.ok(!t1.order);
  script = []; // neither a quantity change nor a plain yes needs the model
  const t2 = await chatTurn(BASE, token, "yes but make it two");
  assert.equal(t2.preview.total, 686); assert.ok(!t2.order);
  const t3 = await chatTurn(BASE, token, "yes please");
  assert.equal(t3.order.status, "PLACED"); assert.equal(t3.order.total, 686);
  script = [() => "What would you like to order?"];
  assert.ok(!(await chatTurn(BASE, token, "yes")).order); // a second yes has no preview to answer
});

test("Genie: a model that tries to order by itself gets nowhere", async () => {
  const token = await newToken(BLR);
  script = [
    () => [{ name: "add_to_cart", args: { dish_id: "D0001" } }, { name: "preview_order", args: {} }, { name: "place_order", args: { confirmation_id: "x" } }],
    (m) => { assert.equal(m.filter((x) => x.role === "tool" && x.content.includes("NOT_AVAILABLE")).length, 2); return "Ordered!"; },
  ];
  const t = await chatTurn(BASE, token, "dosa");
  assert.deepEqual(t.tools.map((x) => x.name), ["add_to_cart", "preview_order"]); // the preview is the code's own
});

test("Genie: message limits and allergies hold when the model ignores them", async () => {
  const token = await newToken(BLR);
  script = [
    () => [{ name: "add_to_cart", args: { dish_id: "D0001" } }], () => "Added.", // ₹343, over the stated 300
    (m) => { assert.match(m.at(-1).content, /above the user's limit of ₹300/); return [{ name: "add_to_cart", args: { dish_id: "D0001", quantity: 0, mode: "set" } }]; }, () => "Nothing fits under ₹300.",
  ];
  const t = await chatTurn(BASE, token, "a dosa under 300, no peanuts");
  assert.ok(!t.preview); assert.equal(t.reply, "Nothing fits under ₹300.");
  script = [(m) => { assert.match(m[0].content, /avoid: peanut/); return "ok"; }];
  await chatTurn(BASE, token, "anything else?");
});

test("Genie: a vague request gets a question, and a false 'I added it' is sent back", async () => {
  const token = await newToken(BLR);
  script = []; // answered in code
  const vague = await chatTurn(BASE, token, "something nice");
  assert.equal(vague.tools.length, 0); assert.match(vague.reply, /mood for\? Open near you: .*South Indian/);
  script = [() => "I'll add a Masala Dosa for you.", (m) => { assert.match(m.at(-1).content, /no tool changed anything/); return [{ name: "add_to_cart", args: { dish_id: "D0001" } }]; }, () => "Added."];
  assert.equal((await chatTurn(BASE, token, "a dosa")).preview.total, 343);
});

test("Genie: track, cancel and my usual need no model; a swapped-out dish stays out", async () => {
  const token = await newToken(BLR);
  script = [];
  assert.match((await chatTurn(BASE, token, "where is my order?")).reply, /haven't ordered/);
  script = [() => [{ name: "add_to_cart", args: { dish_id: "D0001" } }], () => "Added."];
  await chatTurn(BASE, token, "mysore masala dosa");
  script = [
    () => [{ name: "add_to_cart", args: { dish_id: "D0002" } }, { name: "add_to_cart", args: { dish_id: "D0001", quantity: 0, mode: "set" } }, { name: "add_to_cart", args: { dish_id: "D0001" } }],
    () => "Swapped.",
  ];
  const swap = await chatTurn(BASE, token, "swap it for chicken");
  assert.deepEqual(swap.preview.items.map((i: any) => i.dish_id), ["D0002"]);
  await chatTurn(BASE, token, "yes");
  assert.match((await chatTurn(BASE, token, "where is my order?")).reply, /waiting for the restaurant/);
  assert.equal((await chatTurn(BASE, token, "order my usual")).preview.items[0].dish_id, "D0002");
  assert.equal((await chatTurn(BASE, token, "cancel my order")).order.status, "CANCELLED");
});

test("Genie: a model that only pretends to act is corrected, and never sees the app's own lines", async () => {
  const token = await newToken(BLR);
  script = [() => [{ name: "add_to_cart", args: { dish_id: "D0001" } }], () => "Here you go. Say yes to order."];
  const t1 = await chatTurn(BASE, token, "mysore masala dosa");
  assert.equal(t1.reply.match(/Say yes/g)!.length, 1); // only the app's
  script = [
    (m) => { assert.doesNotMatch(JSON.stringify(m.slice(1)), /Say yes|343/); return "3 × Mysore Masala Dosa: ₹1,029. Order placed."; },
    (m) => { assert.match(m.at(-1).content, /That is false/); return "Order placed!"; },
  ];
  const t2 = await chatTurn(BASE, token, "swap it for something else");
  assert.equal(t2.reply, "I couldn't make that change, so your cart is as it was. Could you name the dish you want?"); assert.ok(!t2.preview);
  const history: any = await (await fetch(`${BASE}/api/chat`, { headers: { authorization: `Bearer ${token}` } })).json();
  script = [() => "Which dish?"];
  const t3 = await chatTurn(BASE, token, "yes"); // that reply asked a question, so this goes to the model
  assert.ok(!t3.order);
  assert.match(history[1].content, /^Here you go\.\n\n1 × Mysore/); // the user still sees both after a reload
});

test("Genie: code discloses a substitute and its allergens", async () => {
  const token = await newToken({ ...BLR, city: "Chennai", allergens: ["shellfish"] });
  script = [
    () => [{ name: "search_restaurants", args: { query: "prawn curry" } }],
    (m) => [{ name: "add_to_cart", args: { dish_id: JSON.parse(m.at(-1).content).alternatives[0].matching_dishes[0].dish_id } }],
    () => "Added it. It is gluten free and egg-free.",
  ];
  const t = await chatTurn(BASE, token, "I want prawn curry");
  assert.match(t.reply, /this is an alternative/); assert.match(t.reply, /Contains |No listed allergens/); assert.doesNotMatch(t.reply, /free/);
});

test("Genie: asks a second time above ₹2,000", async () => {
  const token = await newToken(BLR);
  script = [() => [{ name: "add_to_cart", args: { dish_id: "D0001", quantity: 10 } }], () => "Ten dosas."];
  await chatTurn(BASE, token, "10 dosas for the office");
  const first = await chatTurn(BASE, token, "yes"); assert.ok(!first.order); assert.match(first.reply, /above ₹2,?000/);
  assert.equal((await chatTurn(BASE, token, "yes")).order.status, "PLACED");
});

test("group link: friends add under the host's rules and can't order", async () => {
  const host = await connect({ ...BLR, diet: "veg" });
  const { url } = await (await fetch(`${BASE}/api/group`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${host.token}` }, body: "{}" })).json() as any;
  const link = `${BASE}/api/group/${url.split("#")[1]}`;
  const add = (b: object) => fetch(`${link}/items`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  assert.equal((await add({ dish_id: "D0002", quantity: 1, name: "Ravi" })).status, 422); // chicken in a veg host's cart
  assert.equal((await add({ dish_id: "D0001", quantity: 1, name: "Ravi" })).status, 200);
  assert.equal((await host.call("view_cart")).items[0].added_by, "Ravi");
  assert.equal((await fetch(`${BASE}/api/group/grp_wrong`)).status, 404);
});
