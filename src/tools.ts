// The eight MCP tools. One definition each: schema, output schema and handler. The REST API, external MCP clients
// and Genie all come through runTool, so there is one place to validate and one set of rules.
import { z } from "zod";
import { AppError, type Env, type User } from "./types.ts";
import { menu, search } from "./catalog.ts";
import { addToCart, constraintsFor, viewCart } from "./cart.ts";
import { cancelOrder, placeOrder, previewOrder, trackOrder } from "./orders.ts";

const int = z.number().int(), rupees = z.number().min(0);
const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const dish = z.object({
  dish_id: z.string(), name: z.string(), price: rupees, veg_type: z.enum(["veg", "egg", "nonveg"]), jain: z.boolean(),
  spice_level: int, allergens: z.array(z.string()), prep_minutes: int, rating: z.number(), eta_minutes: int,
});
const restaurant = z.object({
  restaurant_id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(), price_band: int, open: z.boolean(), open_hours: z.string(), travel_minutes: int,
});
const match = restaurant.extend({ matching_dishes: z.array(dish) });
const place = z.object({ restaurant_id: z.string(), name: z.string() });
const cartItem = z.object({
  dish_id: z.string(), name: z.string(), quantity: int, unit_price: rupees, line_total: rupees, spice_level: int, veg_type: z.string(), allergens: z.array(z.string()), added_by: z.string(),
});
const cart = z.object({
  version: int, constraints: z.object({ diet, allergens: z.array(z.string()) }), problems: z.array(z.string()), restaurant: place.nullable(),
  items: z.array(cartItem), total: rupees, item_count: int, eta_minutes: int,
});
const order = z.object({
  order_id: z.string(), status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]), restaurant: z.string(),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), quantity: int, unit_price: rupees })), total: rupees, eta_minutes: int,
  placed_at: z.string(), can_cancel: z.boolean(), timeline: z.array(z.object({ status: z.string(), at: z.string() })),
});

const tool = <I extends z.ZodObject, O extends z.ZodObject>(t: {
  description: string; input: I; output: O; readOnly?: boolean; destructive?: boolean; run: (env: Env, user: User, a: z.output<I>) => Promise<z.input<O>>;
}) => t;

export const TOOLS = {
  search_restaurants: tool({
    description: "Find open restaurants in the user's city with dishes that match. Dishes that break the user's diet or contain their allergens are already removed; excluded_for_safety says how many. If nothing safe matches, say so and offer a dish from alternatives. All prices are rupees.",
    input: z.object({
      query: z.string().max(100).optional().describe("Dish or restaurant name only, e.g. 'paneer biryani'. Not diet, allergens, taste, price or meal time: those have their own fields. Leave out if no dish is named."),
      cuisine: z.enum(["South Indian", "North Indian", "Chinese", "Street Food", "Biryani", "Seafood", "Healthy", "Desserts"]).optional(),
      veg_only: z.boolean().optional(),
      min_price: rupees.optional(), max_price: rupees.optional().describe("Highest price of one dish"),
      min_rating: z.number().min(0).max(5).optional().describe("Restaurant rating"),
      max_eta_minutes: int.min(1).optional().describe("Preparation plus travel time"),
      min_spice: int.min(0).max(5).optional().describe("0 to 5. Spicy is 3 or more"), max_spice: int.min(0).max(5).optional().describe("Mild is 1 or less"),
      exclude_allergens: z.array(z.string().max(40)).max(20).optional().describe("Extra allergens to avoid, on top of the profile"),
      diet: diet.optional().describe("Only if stricter than the profile"),
      open_only: z.boolean().optional().describe("Default true"),
      sort_by: z.enum(["relevance", "rating", "price", "eta"]).optional(), limit: int.min(1).max(20).optional().describe("Default 5"),
    }),
    output: z.object({ restaurants: z.array(match), alternatives: z.array(match), total_restaurants: int, excluded_for_safety: int, cuisines_open_in_city: z.array(z.string()), hint: z.string() }),
    readOnly: true,
    run: async (env, user, { exclude_allergens, diet, ...q }) => search(env, user, await constraintsFor(env, user, { diet, allergens: exclude_allergens }), q),
  }),
  get_menu: tool({
    description: "The full menu of one restaurant. `dishes` are safe for this user; `not_allowed` lists dishes that can't be added, and why.",
    input: z.object({ restaurant_id: z.string().max(40).describe("e.g. R001") }),
    output: z.object({ restaurant, dishes: z.array(dish), not_allowed: z.array(z.object({ dish_id: z.string(), name: z.string(), reason: z.string() })) }),
    readOnly: true,
    run: async (env, user, a) => menu(env, user, await constraintsFor(env, user), a.restaurant_id),
  }),
  add_to_cart: tool({
    description: "Add a dish, or change its quantity. mode 'add' (default) adds to what is there; mode 'set' sets the exact quantity, and quantity 0 removes the dish. To swap, remove the old dish and add the new one. Refuses dishes that break the user's diet or allergens, and closed restaurants.",
    input: z.object({
      dish_id: z.string().max(40).describe("e.g. D0001"), quantity: int.min(0).max(20).optional().describe("Default 1"), mode: z.enum(["add", "set"]).optional(),
      replace_cart: z.boolean().optional().describe("Empty the cart first if it holds another restaurant's dishes. Only after asking the user."),
      avoid_allergens: z.array(z.string().max(40)).max(20).optional().describe("Extra allergens to avoid for this whole order"),
      diet: diet.optional().describe("Stricter diet for this whole order"),
    }),
    output: cart,
    run: (env, user, a) => addToCart(env, user, a),
  }),
  view_cart: tool({
    description: "The current cart: items, total, delivery estimate, and problems that block ordering.",
    input: z.object({}), output: cart, readOnly: true, run: (env, user) => viewCart(env, user),
  }),
  preview_order: tool({
    description: "Final check before ordering. Returns the summary and a confirmation_id valid for 10 minutes and for this exact cart. Show the user the items, total, address and warnings, then wait for a clear yes. Never go straight to place_order.",
    input: z.object({ max_total: rupees.optional().describe("The most the user said they want to spend. The preview fails if the total is higher.") }),
    output: z.object({
      confirmation_id: z.string(), expires_at: z.string(), restaurant: place, items: z.array(cartItem), total: rupees, eta_minutes: int,
      deliver_to: z.string(), warnings: z.array(z.string()), needs_second_confirmation: z.boolean(),
    }),
    run: (env, user, a) => previewOrder(env, user, a.max_total),
  }),
  place_order: tool({
    description: "Place the order. Needs the confirmation_id from preview_order and the user's explicit yes to that preview. Above ₹2,000 it fails the first time with SECOND_CONFIRMATION_REQUIRED: ask the user again, and only after a second yes retry with confirm_high_value: true.",
    input: z.object({ confirmation_id: z.string().max(80), confirm_high_value: z.boolean().optional() }),
    output: order, destructive: true,
    run: (env, user, a) => placeOrder(env, user, a.confirmation_id, a.confirm_high_value),
  }),
  track_order: tool({
    description: "Status and timeline of an order. Leave out order_id for the latest one.",
    input: z.object({ order_id: z.string().max(80).optional() }), output: order, readOnly: true, run: (env, user, a) => trackOrder(env, user, a.order_id),
  }),
  cancel_order: tool({
    description: "Cancel an order. Works only before the kitchen starts preparing. Only when the user asks.",
    input: z.object({ order_id: z.string().max(80) }), output: order, destructive: true, run: (env, user, a) => cancelOrder(env, user, a.order_id),
  }),
};
export type ToolName = keyof typeof TOOLS;

// Built once at start-up, not per request.
export const TOOL_LIST = Object.entries(TOOLS).map(([name, t]) => ({
  name, description: t.description,
  inputSchema: z.toJSONSchema(t.input, { io: "input" }) as { type: "object" },
  outputSchema: z.toJSONSchema(t.output) as { type: "object" },
  annotations: { readOnlyHint: !!t.readOnly, destructiveHint: !!t.destructive, openWorldHint: false },
}));

export async function runTool(env: Env, user: User, name: string, args: unknown): Promise<Record<string, unknown>> {
  if (!Object.hasOwn(TOOLS, name)) throw new AppError("UNKNOWN_TOOL", `No tool called ${name}.`, 404);
  const t = TOOLS[name as ToolName];
  // Models often send null for "not given"
  const given = Object.fromEntries(Object.entries((args ?? {}) as object).filter(([, v]) => v !== null));
  const parsed = t.input.safeParse(given);
  if (!parsed.success) throw new AppError("INVALID_INPUT", parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return (t.run as (e: Env, u: User, a: unknown) => Promise<Record<string, unknown>>)(env, user, parsed.data);
}
