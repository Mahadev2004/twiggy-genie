import { AppError, type Constraints, type Diet, type Dish, type Env, type User } from "./types.ts";
import { blockReason, dishAllergens, tighten } from "./guard.ts";
import { getRestaurant, toDish, travelMinutes } from "./catalog.ts";
import { randomId, sha256 } from "./auth.ts";

interface CartRow { restaurant_id: string | null; version: number; avoid_allergens: string; diet: Diet | null }
const cartRow = async (env: Env, userId: string) =>
  (await env.DB.prepare("SELECT restaurant_id, version, avoid_allergens, diet FROM carts WHERE user_id = ?").bind(userId).first<CartRow>())!;

/** Profile rules plus whatever was said for this order. Every read and write below goes through this. */
export async function constraintsFor(env: Env, user: User, extra: { diet?: Diet; allergens?: string[] } = {}): Promise<Constraints> {
  const c = await cartRow(env, user.id);
  return tighten(tighten(user, c.diet, JSON.parse(c.avoid_allergens)), extra.diet, extra.allergens);
}

export async function viewCart(env: Env, user: User) {
  const cart = await cartRow(env, user.id);
  const { results } = await env.DB.prepare("SELECT d.*, i.quantity, i.added_by FROM cart_items i JOIN dishes d ON d.id = i.dish_id WHERE i.user_id = ? ORDER BY i.rowid")
    .bind(user.id).all<any>();
  const c = tighten(user, cart.diet, JSON.parse(cart.avoid_allergens));
  const dishes = results.map((x) => ({ d: toDish(x) as Dish, quantity: x.quantity as number, added_by: x.added_by as string }));
  const r = dishes.length ? await getRestaurant(env, cart.restaurant_id!) : null;
  // Re-checked on every view: the profile may have changed, or the restaurant closed, since the dish was added.
  const problems = dishes.map(({ d }) => blockReason(d, c)?.message).filter((m) => m != null);
  if (r && !r.is_open) problems.push(`${r.name} is closed right now.`);
  if (r && r.city !== user.city) problems.push(`${r.name} does not deliver to ${user.city}.`);
  return {
    version: cart.version, constraints: c, problems,
    restaurant: r && { restaurant_id: r.id, name: r.name },
    items: dishes.map(({ d, quantity, added_by }) => ({ dish_id: d.id, name: d.name, quantity, unit_price: d.price, line_total: d.price * quantity, spice_level: d.spice, veg_type: d.veg_type, allergens: dishAllergens(d), added_by })),
    total: dishes.reduce((s, x) => s + x.d.price * x.quantity, 0),
    item_count: dishes.reduce((s, x) => s + x.quantity, 0),
    eta_minutes: r ? Math.max(...dishes.map((x) => x.d.prep_minutes)) + travelMinutes(user, r) : 0,
  };
}
export type Cart = Awaited<ReturnType<typeof viewCart>>;

export interface AddInput { dish_id: string; quantity?: number; mode?: "add" | "set"; replace_cart?: boolean; avoid_allergens?: string[]; diet?: Diet; added_by?: string }

export async function addToCart(env: Env, user: User, a: AddInput) {
  const row = await env.DB.prepare("SELECT * FROM dishes WHERE id = ?").bind(a.dish_id).first<any>();
  if (!row) throw new AppError("NOT_FOUND", `No dish with id ${a.dish_id}. Use a dish_id returned by search_restaurants or get_menu.`, 404);
  const dish = toDish(row), cart = await cartRow(env, user.id);
  const { results: items } = await env.DB.prepare("SELECT dish_id, quantity FROM cart_items WHERE user_id = ?").bind(user.id).all<{ dish_id: string; quantity: number }>();
  const current = items.find((i) => i.dish_id === dish.id)?.quantity ?? 0;
  const quantity = a.mode === "set" ? a.quantity ?? 1 : current + (a.quantity ?? 1);

  if (quantity === 0) { // removing is always allowed
    await env.DB.batch([
      env.DB.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").bind(user.id, dish.id),
      env.DB.prepare("UPDATE carts SET version = version + 1 WHERE user_id = ?").bind(user.id),
    ]);
    return viewCart(env, user);
  }

  const c = await constraintsFor(env, user, { diet: a.diet, allergens: a.avoid_allergens });
  const why = blockReason(dish, c);
  if (why) throw new AppError(why.code, `${why.message} It was not added. Offer a safe alternative.`, 422);
  const r = await getRestaurant(env, dish.restaurant_id);
  if (r.city !== user.city) throw new AppError("OUT_OF_AREA", `${r.name} does not deliver to ${user.city}.`, 422);
  if (!r.is_open) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and can't take orders. Pick an open restaurant.`, 409);
  const switching = items.length > 0 && cart.restaurant_id !== r.id;
  if (switching && !a.replace_cart) throw new AppError("DIFFERENT_RESTAURANT", `The cart has dishes from another restaurant, and one order is one restaurant. Ask the user, then retry with replace_cart: true to start over at ${r.name}.`, 409);
  if (quantity > 20) throw new AppError("QUANTITY_LIMIT", "At most 20 of one dish per order.");

  await env.DB.batch([
    ...(switching ? [env.DB.prepare("DELETE FROM cart_items WHERE user_id = ?").bind(user.id)] : []),
    saveConstraints(env, user, c, r.id),
    env.DB.prepare("INSERT INTO cart_items (user_id, dish_id, quantity, added_by) VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET quantity = excluded.quantity")
      .bind(user.id, dish.id, quantity, a.added_by ?? ""),
  ]);
  return viewCart(env, user);
}

const saveConstraints = (env: Env, user: User, c: Constraints, restaurantId: string | null = null) =>
  env.DB.prepare("UPDATE carts SET version = version + 1, avoid_allergens = ?, diet = ?, restaurant_id = COALESCE(?, restaurant_id) WHERE user_id = ?")
    .bind(JSON.stringify(c.allergens.filter((x) => !user.allergens.includes(x))), c.diet === user.diet ? null : c.diet, restaurantId, user.id);

/** Remember "no peanuts" / "I'm vegetarian" for the rest of this order, whatever the model does with it. */
export async function rememberConstraints(env: Env, user: User, diet: Diet | undefined, allergens: string[]) {
  const before = await constraintsFor(env, user), after = tighten(before, diet, allergens);
  if (JSON.stringify(before) !== JSON.stringify(after)) await saveConstraints(env, user, after).run();
}

// Group orders: a friend with the link can add dishes to the host's cart, under the host's rules. They can't order.
export async function createGroupLink(env: Env, user: User) {
  const token = randomId("grp");
  await env.DB.prepare("INSERT INTO group_links (hash, user_id, expires_at) VALUES (?,?,?)").bind(await sha256(token), user.id, Date.now() + 3 * 3_600_000).run();
  return token;
}
export async function groupHost(env: Env, token: string): Promise<User> {
  const u = await env.DB.prepare("SELECT u.id,u.name,u.city,u.lat,u.lng,u.diet,u.allergens,u.budget FROM group_links g JOIN users u ON u.id = g.user_id WHERE g.hash = ? AND g.expires_at > ?")
    .bind(await sha256(token), Date.now()).first<any>();
  if (!u) throw new AppError("LINK_EXPIRED", "This group link has expired. Ask your friend for a new one.", 404);
  return { ...u, email: null, address: "", allergens: JSON.parse(u.allergens) };
}
