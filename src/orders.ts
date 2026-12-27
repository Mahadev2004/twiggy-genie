import { AppError, type Env, type User } from "./types.ts";
import { randomId } from "./auth.ts";
import { viewCart } from "./cart.ts";

export const CONFIRMATION_TTL_MS = 10 * 60_000;
export const HIGH_VALUE = 2000;

// The order simulator. Status is a pure function of time since the order was placed, so every reader sees the
// same status and there is no background job to fail. Real seconds, compressed for a demo.
const STAGES = [["PLACED", 0], ["ACCEPTED", 30], ["PREPARING", 90], ["OUT_FOR_DELIVERY", 180], ["DELIVERED", 300]] as const;
const CANCEL_BEFORE_S = STAGES[2][1];
export type Status = (typeof STAGES)[number][0] | "CANCELLED";
export function statusAt(placedAt: number, cancelledAt: number | null, now = Date.now()): Status {
  if (cancelledAt) return "CANCELLED";
  return STAGES.findLast(([, s]) => now - placedAt >= s * 1000)?.[0] ?? "PLACED";
}

interface OrderRow { id: string; restaurant_name: string; items: string; total: number; eta_minutes: number; placed_at: number; cancelled_at: number | null }
const orderView = (o: OrderRow) => {
  const status = statusAt(o.placed_at, o.cancelled_at), end = o.cancelled_at ?? Date.now();
  return {
    order_id: o.id, status, restaurant: o.restaurant_name, items: JSON.parse(o.items) as { dish_id: string; name: string; quantity: number; unit_price: number }[],
    total: o.total, eta_minutes: o.eta_minutes, placed_at: new Date(o.placed_at).toISOString(), can_cancel: status === "PLACED" || status === "ACCEPTED",
    timeline: STAGES.filter(([, s]) => end - o.placed_at >= s * 1000).map(([st, s]) => ({ status: st as string, at: new Date(o.placed_at + s * 1000).toISOString() }))
      .concat(o.cancelled_at ? [{ status: "CANCELLED", at: new Date(o.cancelled_at).toISOString() }] : []),
  };
};
const ORDER = "SELECT o.*, r.name restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id WHERE o.user_id = ?";

export async function listOrders(env: Env, user: User, limit = 10) {
  return (await env.DB.prepare(`${ORDER} ORDER BY o.placed_at DESC LIMIT ?`).bind(user.id, limit).all<OrderRow>()).results.map(orderView);
}
export async function trackOrder(env: Env, user: User, id?: string) {
  const row = id
    ? await env.DB.prepare(`${ORDER} AND o.id = ?`).bind(user.id, id).first<OrderRow>()
    : await env.DB.prepare(`${ORDER} ORDER BY o.placed_at DESC LIMIT 1`).bind(user.id).first<OrderRow>();
  if (!row) throw new AppError("NOT_FOUND", id ? `No order ${id} for this user.` : "This user has no orders yet.", 404);
  return orderView(row);
}

export async function previewOrder(env: Env, user: User, maxTotal?: number) {
  const cart = await viewCart(env, user);
  if (!cart.items.length) throw new AppError("EMPTY_CART", "The cart is empty. Add a dish first.");
  if (cart.problems.length) throw new AppError("CART_BLOCKED", `This cart can't be ordered: ${cart.problems.join(" ")}`, 422);
  if (maxTotal && cart.total > maxTotal) throw new AppError("OVER_LIMIT", `The total is ₹${cart.total}, above the user's limit of ₹${maxTotal}. Lower the quantity or pick cheaper dishes.`, 422);
  const warnings = [
    ...(cart.total > HIGH_VALUE ? [`Total ₹${cart.total} is above ₹${HIGH_VALUE}.`] : []),
    ...(cart.total > user.budget ? [`Total ₹${cart.total} is above the user's usual budget of ₹${user.budget}.`] : []),
  ];
  const id = randomId("cnf"), expires = Date.now() + CONFIRMATION_TTL_MS;
  await env.DB.prepare("INSERT INTO confirmations (id, user_id, cart_version, total, expires_at) VALUES (?,?,?,?,?)")
    .bind(id, user.id, cart.version, cart.total, expires).run();
  return {
    confirmation_id: id, expires_at: new Date(expires).toISOString(), restaurant: cart.restaurant!, items: cart.items, total: cart.total,
    eta_minutes: cart.eta_minutes, deliver_to: user.address || user.city, warnings, needs_second_confirmation: cart.total > HIGH_VALUE,
  };
}
export type Preview = Awaited<ReturnType<typeof previewOrder>>;

export async function placeOrder(env: Env, user: User, confirmationId: string, confirmHighValue = false) {
  const conf = await env.DB.prepare("SELECT * FROM confirmations WHERE id = ? AND user_id = ?").bind(confirmationId, user.id)
    .first<{ cart_version: number; total: number; challenged_at: number | null; expires_at: number; used_at: number | null }>();
  if (!conf) throw new AppError("CONFIRMATION_INVALID", "Unknown confirmation id. Call preview_order, show the preview, and get the user's yes first.", 422);
  if (conf.used_at) throw new AppError("CONFIRMATION_USED", "This confirmation id was already used for an order.", 409);
  if (conf.expires_at <= Date.now()) throw new AppError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again.", 410);
  const cart = await viewCart(env, user);
  if (cart.version !== conf.cart_version || cart.total !== conf.total) throw new AppError("CART_CHANGED", "The cart changed after the preview. Call preview_order again and show the new total.", 409);
  if (cart.problems.length) throw new AppError("CART_BLOCKED", `This cart can't be ordered: ${cart.problems.join(" ")}`, 422);

  // Above ₹2,000 the first call always fails, so a client can't skip the second question by setting the flag up front.
  if (conf.total > HIGH_VALUE && !(conf.challenged_at && confirmHighValue)) {
    await env.DB.prepare("UPDATE confirmations SET challenged_at = ? WHERE id = ?").bind(Date.now(), confirmationId).run();
    throw new AppError("SECOND_CONFIRMATION_REQUIRED", `Total ₹${conf.total} is above ₹${HIGH_VALUE}. Nothing was ordered. Tell the user this and ask again. Only if they say yes again, call place_order with the same confirmation_id and confirm_high_value: true.`, 409);
  }

  // One transaction. The first statement claims the id only if it is still unused, unexpired and matches the cart;
  // the others do nothing unless that claim succeeded. Two racing calls produce one order.
  const id = randomId("ord", 8), now = Date.now(), items = cart.items.map(({ dish_id, name, quantity, unit_price }) => ({ dish_id, name, quantity, unit_price }));
  const placed = "EXISTS (SELECT 1 FROM orders WHERE id = ?)";
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE confirmations SET used_at = ?1, order_id = ?2 WHERE id = ?3 AND user_id = ?4 AND used_at IS NULL AND expires_at > ?1
      AND cart_version = (SELECT version FROM carts WHERE user_id = ?4)`).bind(now, id, confirmationId, user.id),
    env.DB.prepare(`INSERT INTO orders (id, user_id, confirmation_id, restaurant_id, items, total, eta_minutes, placed_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE EXISTS (SELECT 1 FROM confirmations WHERE id = ?3 AND order_id = ?1)`)
      .bind(id, user.id, confirmationId, cart.restaurant!.restaurant_id, JSON.stringify(items), cart.total, cart.eta_minutes, now),
    env.DB.prepare(`DELETE FROM cart_items WHERE user_id = ? AND ${placed}`).bind(user.id, id),
    env.DB.prepare(`UPDATE carts SET restaurant_id = NULL, version = version + 1, avoid_allergens = '[]', diet = NULL WHERE user_id = ? AND ${placed}`).bind(user.id, id),
  ]);
  if (!res[0].meta.changes) throw new AppError("CART_CHANGED", "The cart or confirmation changed while ordering. Call preview_order again.", 409);
  return trackOrder(env, user, id);
}

export async function cancelOrder(env: Env, user: User, id: string) {
  const now = Date.now();
  const res = await env.DB.prepare("UPDATE orders SET cancelled_at = ? WHERE id = ? AND user_id = ? AND cancelled_at IS NULL AND placed_at > ?")
    .bind(now, id, user.id, now - CANCEL_BEFORE_S * 1000).run();
  const order = await trackOrder(env, user, id);
  if (!res.meta.changes) throw new AppError("CANNOT_CANCEL", `Order ${id} is ${order.status}. Orders can be cancelled only before the kitchen starts preparing.`, 409);
  return order;
}

/** What this user usually orders, for "my usual". */
export async function favourites(env: Env, user: User) {
  const counts = new Map<string, { dish_id: string; name: string; restaurant: string; times: number }>();
  for (const o of await listOrders(env, user, 30)) if (o.status !== "CANCELLED") for (const i of o.items) {
    const f = counts.get(i.dish_id) ?? { dish_id: i.dish_id, name: i.name, restaurant: o.restaurant, times: 0 };
    f.times++; counts.set(i.dish_id, f);
  }
  return [...counts.values()].sort((a, b) => b.times - a.times).slice(0, 3);
}
