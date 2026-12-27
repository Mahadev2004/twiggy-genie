import { AppError, type Env, type User } from "./types.ts";
import { authenticate, createEvalUser, issueToken, logIn, logOut, signUp, updateProfile } from "./auth.ts";
import { addToCart, createGroupLink, groupHost, viewCart } from "./cart.ts";
import { listOrders, trackOrder } from "./orders.ts";
import { runTool, TOOLS } from "./tools.ts";
import { handleMcp } from "./mcp.ts";
import { chat } from "./agent.ts";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id", "access-control-allow-methods": "POST, GET, DELETE, OPTIONS", "access-control-expose-headers": "mcp-session-id, www-authenticate" };
const sessionCookie = (token: string, maxAge = 7 * 86_400) => ({ "set-cookie": `session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}` });

async function body(req: Request): Promise<any> {
  // Also stops cross-site form posts: a form can't send this content type without a CORS preflight
  if (!req.headers.get("content-type")?.includes("application/json")) throw new AppError("INVALID_BODY", "Send JSON with content-type: application/json.", 415);
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new AppError("INVALID_BODY", "The body must be a JSON object.");
  return b;
}

function sse(ctx: ExecutionContext, run: (emit: (event: string, data: unknown) => void, closed: () => boolean) => Promise<void>) {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const w = writable.getWriter(), enc = new TextEncoder();
  let gone = false;
  const emit = (event: string, data: unknown) => { w.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => { gone = true; }); };
  ctx.waitUntil(run(emit, () => gone).catch((e) => {
    if (!(e instanceof AppError)) console.error("stream failed", e);
    const quota = /4006|neurons|quota|429|3040|capacity/i.test(String(e));
    emit("error", e instanceof AppError ? { code: e.code, message: e.message }
      : quota ? { code: "MODEL_BUSY", message: "The AI model is at its limit right now. Try again in a minute." } : { code: "INTERNAL", message: "Something went wrong. Try again." });
  }).finally(() => w.close().catch(() => {})));
  return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

/** Query strings are text; turn them into the types the tool schema expects. */
function searchArgs(q: URLSearchParams) {
  const shape = TOOLS.search_restaurants.input.shape as Record<string, unknown>;
  return Object.fromEntries([...q].filter(([k]) => k in shape).map(([k, v]) =>
    [k, k === "exclude_allergens" ? v.split(",") : v === "true" ? true : v === "false" ? false : k !== "query" && v !== "" && !isNaN(+v) ? +v : v]));
}

async function api(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const route = `${req.method} ${url.pathname.slice(4)}`;
  switch (route) {
    case "GET /health": return Response.json({ ok: true, dishes: await env.DB.prepare("SELECT COUNT(*) n FROM dishes").first("n") });
    case "GET /cities": return Response.json((await env.DB.prepare("SELECT DISTINCT city FROM restaurants ORDER BY city").all()).results.map((r) => r.city));
    case "POST /eval/token": return Response.json({ token: await createEvalUser(env, await body(req)) });
    case "POST /signup": return Response.json({ ok: true }, { status: 201, headers: sessionCookie(await signUp(env, await body(req))) });
    case "POST /login": return Response.json({ ok: true }, { headers: sessionCookie(await logIn(env, await body(req))) });
    case "POST /logout": await logOut(env, req); return Response.json({ ok: true }, { headers: sessionCookie("", 0) });
  }

  // Group links carry their own secret, so a friend needs no account
  const group = url.pathname.match(/^\/api\/group\/([\w-]+)(\/items)?$/);
  if (group) {
    const host = await groupHost(env, group[1]);
    if (req.method === "POST" && group[2]) {
      const { name, ...item } = await body(req);
      const args = TOOLS.add_to_cart.input.pick({ dish_id: true }).extend({ quantity: TOOLS.add_to_cart.input.shape.quantity }).safeParse(item);
      if (!args.success || !args.data.quantity) throw new AppError("INVALID_INPUT", "Send a dish_id and a quantity of 1 or more.");
      await addToCart(env, host, { ...args.data, added_by: String(name ?? "").trim().slice(0, 40) || "A friend" });
    }
    const cart = await viewCart(env, host);
    const menu = cart.restaurant ? await runTool(env, host, "get_menu", { restaurant_id: cart.restaurant.restaurant_id }) : null;
    return Response.json({ host: host.name, cart: { restaurant: cart.restaurant, items: cart.items, total: cart.total }, dishes: menu?.dishes ?? [] });
  }

  const user = await authenticate(env, req);
  const tool = async (name: string, args: unknown, status = 200) => Response.json(await runTool(env, user, name, args), { status });
  switch (route) {
    case "GET /profile": return Response.json(user);
    case "PUT /profile": await updateProfile(env, user, await body(req)); return Response.json(await authenticate(env, req));
    case "POST /mcp-token": return Response.json({ token: await issueToken(env, user.id, "mcp", 30), url: `${url.origin}/mcp` });
    case "GET /restaurants": return tool("search_restaurants", searchArgs(url.searchParams));
    case "GET /cart": return tool("view_cart", {});
    case "POST /cart/items": return tool("add_to_cart", await body(req));
    case "POST /orders/preview": return tool("preview_order", await body(req));
    case "POST /orders": return tool("place_order", await body(req), 201);
    case "GET /orders": return Response.json(await listOrders(env, user));
    case "POST /group": return Response.json({ url: `${url.origin}/join.html#${await createGroupLink(env, user)}` });
    case "GET /chat": return Response.json((await env.DB.prepare("SELECT role, trim(content || char(10) || char(10) || app_text, char(10)) content FROM (SELECT id, role, content, app_text FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 40) ORDER BY id").bind(user.id).all()).results);
    case "POST /chat": {
      const message = String((await body(req)).message ?? "").trim();
      if (!message || message.length > 1000) throw new AppError("INVALID_INPUT", "Write a message of up to 1,000 characters.");
      return sse(ctx, (emit) => chat(env, user, message, (r) => (ctx as any).exports.default.fetch(r), emit));
    }
  }
  const menuId = route.match(/^GET \/restaurants\/(\w+)\/menu$/)?.[1];
  if (menuId) return tool("get_menu", { restaurant_id: menuId });
  const [, orderId, action] = url.pathname.match(/^\/api\/orders\/(\w+)(\/cancel|\/events)?$/) ?? [];
  if (orderId && req.method === "POST" && action === "/cancel") return tool("cancel_order", { order_id: orderId });
  if (orderId && req.method === "GET" && !action) return tool("track_order", { order_id: orderId });
  if (orderId && req.method === "GET" && action === "/events") return orderEvents(env, ctx, user, orderId);
  throw new AppError("NOT_FOUND", "No such endpoint.", 404);
}

async function orderEvents(env: Env, ctx: ExecutionContext, user: User, id: string) {
  let order = await trackOrder(env, user, id); // 404 before the stream starts
  return sse(ctx, async (emit, closed) => {
    for (let last = ""; !closed(); order = await trackOrder(env, user, id)) {
      if (order.status !== last) emit("order", order);
      last = order.status;
      if (last === "DELIVERED" || last === "CANCELLED") return;
      await new Promise((r) => setTimeout(r, 8000)); // under 50 database reads for a whole delivery
    }
  });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url), mcp = url.pathname === "/mcp";
    if (mcp && req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    let res: Response;
    try {
      res = mcp ? await handleMcp(env, await authenticate(env, req, true), req) : await api(req, env, ctx, url);
    } catch (e) {
      if (!(e instanceof AppError)) console.error(req.method, url.pathname, e);
      const err = e instanceof AppError ? e : new AppError("INTERNAL", "Something went wrong. Try again.", 500);
      res = Response.json({ error: { code: err.code, message: err.message } }, { status: err.status, headers: err.status === 401 ? { "www-authenticate": "Bearer" } : {} });
    }
    if (!mcp) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    return out;
  },
} satisfies ExportedHandler<Env>;
