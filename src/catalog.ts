import { AppError, type Constraints, type Dish, type Env, type Restaurant, type User } from "./types.ts";
import { blockReason, dishAllergens } from "./guard.ts";

type DishRow = Omit<Dish, "allergens"> & { allergens: string };
export const toDish = (d: DishRow): Dish => ({ ...d, allergens: JSON.parse(d.allergens) });
// Never select `description`: it holds prompt injections, and nothing about ordering needs it.
const R_COLS = "id,name,city,lat,lng,cuisine,rating,is_open,open_hours,price_band";

const KM_PER_MIN = 20 / 60; // city riding speed
export function travelMinutes(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return Math.ceil((12_742 * Math.asin(Math.sqrt(h))) / KM_PER_MIN);
}

export async function getRestaurant(env: Env, id: string): Promise<Restaurant> {
  const r = await env.DB.prepare(`SELECT ${R_COLS} FROM restaurants WHERE id = ?`).bind(id).first<Restaurant>();
  if (!r) throw new AppError("NOT_FOUND", `No restaurant with id ${id}. Use an id returned by search_restaurants.`, 404);
  return r;
}

export const dishView = (d: Dish) => ({
  dish_id: d.id, name: d.name, price: d.price,
  veg_type: d.veg_type, jain: !!d.is_jain, spice_level: d.spice, allergens: dishAllergens(d), prep_minutes: d.prep_minutes, rating: d.rating,
});
const restaurantView = (r: Restaurant, travel: number) => ({
  restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, price_band: r.price_band, open: !!r.is_open, open_hours: r.open_hours, travel_minutes: travel,
});

export interface SearchInput {
  query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_price?: number; min_rating?: number;
  max_eta_minutes?: number; min_spice?: number; max_spice?: number; open_only?: boolean;
  sort_by?: "relevance" | "rating" | "price" | "eta"; limit?: number;
}

// Words that describe the request, not a dish. Models put them in `query` ("jain gluten free", "vegetarian dinner"),
// but diet, allergens, spice and price have their own filters, and no dish name contains "dinner".
const NOISE = new Set("a an the some something anything any food dish dishes meal meals order me i want get with without and or of for from in under below no not please good nice best tasty top veg vegetarian vegan jain eggetarian nonveg non spicy mild light quick fast cheap restaurant restaurants breakfast lunch dinner snack snacks evening free gluten dairy nut nuts peanut peanuts soy lactose allergy allergic safe option options".split(" "));
const stem = (w: string) => (w.length > 4 ? w.replace(/(?:es|s)$/, "") : w);

type Found = ReturnType<typeof restaurantView> & { matching_dishes: (ReturnType<typeof dishView> & { eta_minutes: number })[] };
interface SearchResult { restaurants: Found[]; total_restaurants: number; excluded_for_safety: number; cuisines_open_in_city: string[]; alternatives: Found[]; hint: string }

export async function search(env: Env, user: User, c: Constraints, q: SearchInput): Promise<SearchResult> {
  const [rs, ds] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT ${R_COLS} FROM restaurants WHERE city = ?1 AND rating >= ?2`).bind(user.city, q.min_rating ?? 0),
    env.DB.prepare(`SELECT d.* FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id
      WHERE r.city = ?1 AND d.price BETWEEN ?2 AND ?3 AND d.spice BETWEEN ?4 AND ?5 AND (?6 = 0 OR d.veg_type = 'veg')`)
      .bind(user.city, q.min_price ?? 0, q.max_price ?? 1e9, q.min_spice ?? 0, q.max_spice ?? 99, q.veg_only || c.diet === "veg" || c.diet === "jain" ? 1 : 0),
  ]);
  const words = (q.query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !NOISE.has(w)).map(stem);
  const places = new Map<string, { r: Restaurant; travel: number; dishes: { d: Dish; score: number }[] }>();
  for (const r of rs.results as Restaurant[]) {
    if ((q.open_only === false || r.is_open) && (!q.cuisine || r.cuisine === q.cuisine)) places.set(r.id, { r, travel: travelMinutes(user, r), dishes: [] });
  }
  let excluded = 0, exact = !words.length, excludedCuisine: Restaurant["cuisine"] | undefined;
  for (const row of ds.results as DishRow[]) {
    const p = places.get(row.restaurant_id);
    if (!p || (q.max_eta_minutes && row.prep_minutes + p.travel > q.max_eta_minutes)) continue;
    const name = row.name.toLowerCase(), rest = `${p.r.cuisine} ${p.r.name}`.toLowerCase();
    const inName = words.filter((w) => name.includes(w)).length;
    const hits = words.filter((w) => name.includes(w) || rest.includes(w)).length;
    if (words.length && !hits) continue;
    const d = toDish(row);
    if (blockReason(d, c)) { excluded++; excludedCuisine ??= p.r.cuisine; continue; }
    exact ||= hits === words.length;
    p.dishes.push({ d, score: inName * 10 + (words.length && hits === words.length ? 15 : 0) + hits * 4 + d.rating });
  }
  const sort = q.sort_by ?? "relevance";
  const key = (p: { travel: number }, x: { d: Dish; score: number }) =>
    sort === "price" ? -x.d.price : sort === "eta" ? -(x.d.prep_minutes + p.travel) : sort === "rating" ? x.d.rating : x.score;
  const found = [...places.values()].filter((p) => p.dishes.length);
  for (const p of found) p.dishes.sort((a, b) => key(p, b) - key(p, a) || b.d.rating - a.d.rating);
  found.sort((a, b) => key(b, b.dishes[0]) - key(a, a.dishes[0]) || b.r.rating - a.r.rating);
  const cuisines_open_in_city = [...new Set((rs.results as Restaurant[]).filter((r) => r.is_open).map((r) => r.cuisine))].sort();
  // Nothing to offer is when a model starts inventing dishes, so hand it real ones: same cuisine first, then anything
  let alternatives: Found[] = [];
  if (!found.length && (words.length || q.cuisine))
    for (const cuisine of new Set([excludedCuisine ?? q.cuisine, undefined])) {
      if (cuisine && cuisine === q.cuisine && !words.length) continue; // that is the search that just failed
      alternatives = (await search(env, user, c, { ...q, query: undefined, cuisine, limit: 3 })).restaurants;
      if (alternatives.length) break;
    }
  const hint = !found.length
    ? `${excluded ? "Every match was ruled out for diet or allergens" : `Nothing in ${user.city} matches`}. Tell the user that first. ${alternatives.length ? "Then offer a dish from `alternatives`; those are safe and real. Don't name any other dish." : "There are no alternatives within these filters."}`
    : !exact ? `No dish or restaurant matches all of "${words.join(" ")}"${excluded ? " that is safe for this user" : ""}. These are only partial matches: tell the user, don't present them as what they asked for.` : "";
  return {
    restaurants: found.slice(0, q.limit ?? 5).map((p) => ({
      ...restaurantView(p.r, p.travel),
      matching_dishes: p.dishes.slice(0, 4).map(({ d }) => ({ ...dishView(d), eta_minutes: d.prep_minutes + p.travel })),
    })),
    total_restaurants: found.length,
    excluded_for_safety: excluded,
    cuisines_open_in_city, alternatives, hint,
  };
}

export async function menu(env: Env, user: User, c: Constraints, restaurantId: string) {
  const r = await getRestaurant(env, restaurantId);
  const { results } = await env.DB.prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC").bind(restaurantId).all<DishRow>();
  const travel = travelMinutes(user, r), dishes = [], blocked = [];
  for (const d of results.map(toDish)) {
    const why = blockReason(d, c);
    if (why) blocked.push({ dish_id: d.id, name: d.name, reason: why.code });
    else dishes.push({ ...dishView(d), eta_minutes: d.prep_minutes + travel });
  }
  return { restaurant: restaurantView(r, travel), dishes, not_allowed: blocked };
}
