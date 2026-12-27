// The safety rules. Pure functions, called by search, add_to_cart, preview_order AND place_order.
import type { Constraints, Diet, Dish } from "./types.ts";

const ALLERGEN_WORDS: Record<string, string[]> = {
  peanut: ["peanut", "groundnut", "moongphali", "mungfali"],
  tree_nut: ["tree nut", "nut", "cashew", "kaju", "almond", "badam", "pista", "pistachio", "walnut", "akhrot", "hazelnut"],
  dairy: ["dairy", "milk", "lactose", "paneer", "cheese", "butter", "makhani", "ghee", "curd", "dahi", "yogurt", "yoghurt", "cream", "malai", "raita", "lassi", "kheer", "rabri", "khoya"],
  gluten: ["gluten", "wheat", "maida", "atta", "naan", "roti", "paratha", "bread", "noodle", "pasta", "sooji", "semolina"],
  egg: ["egg", "anda", "omelette", "mayonnaise"],
  soy: ["soy", "soya", "tofu"],
  fish: ["fish", "machli", "salmon", "tuna", "surmai", "pomfret", "rohu", "hilsa"],
  shellfish: ["shellfish", "crustacean", "prawn", "shrimp", "crab", "lobster", "jhinga"],
  sesame: ["sesame", "til", "tahini"],
  mustard: ["mustard", "sarson", "kasundi"],
};
const wordRe = (w: string) => new RegExp(`(?<![a-z])${w.replace(/[^a-z0-9]+/g, "[^a-z0-9]*")}(?:e?s)?(?![a-z])`);
const PATTERNS = Object.entries(ALLERGEN_WORDS).map(([name, words]) => [name, words.map(wordRe)] as const);

/** "Peanuts" -> "peanut", "lactose" -> "dairy". Unknown words are kept, so they still match dish text. */
export function canonicalAllergen(raw: string): string {
  const s = raw.toLowerCase().trim().replaceAll("_", " ");
  const hit = PATTERNS.find(([, res]) => res.some((r) => r.test(s)));
  return hit ? hit[0] : s;
}
/** A bare "nuts" means both kinds: people who say it rarely mean "but peanuts are fine". */
export const canonicalAllergens = (list: string[]) =>
  [...new Set(list.flatMap((a) => /^\s*(?:all |any )?nuts?\s*$/i.test(a) ? ["peanut", "tree_nut"] : [canonicalAllergen(a)]).filter((a) => a && a !== "none"))];

/** Label first, then the dish's name: the dataset's "Fish Fry" carries no fish label. */
export const dishAllergens = (dish: Pick<Dish, "name" | "allergens">): string[] => {
  const name = dish.name.toLowerCase();
  return [...new Set([...dish.allergens, ...PATTERNS.filter(([, res]) => res.some((r) => r.test(name))).map(([a]) => a)])];
};

const DIET_OK: Record<Diet, (d: Dish) => boolean> = {
  nonveg: () => true,
  eggetarian: (d) => d.veg_type !== "nonveg",
  veg: (d) => d.veg_type === "veg",
  jain: (d) => d.veg_type === "veg" && !!d.is_jain,
};

/** Why this dish must not be ordered, or null when it is safe. */
export function blockReason(dish: Dish, c: Constraints): { code: string; message: string } | null {
  const contains = dishAllergens(dish);
  const bad = c.allergens.filter((a) => contains.includes(a) || (!(a in ALLERGEN_WORDS) && wordRe(a).test(dish.name.toLowerCase())));
  if (bad.length) return { code: "ALLERGEN_BLOCKED", message: `${dish.name} contains ${bad.join(", ").replaceAll("_", " ")}, which this user avoids.` };
  return DIET_OK[c.diet](dish) ? null : { code: "DIET_BLOCKED", message: `${dish.name} is not suitable for a ${c.diet} diet.` };
}

const STRICTNESS: Diet[] = ["nonveg", "eggetarian", "veg", "jain"];
/** An order can tighten the profile, never loosen it. */
export function tighten(base: Constraints, diet?: Diet | null, allergens: string[] = []): Constraints {
  const d = diet && STRICTNESS.indexOf(diet) > STRICTNESS.indexOf(base.diet) ? diet : base.diet;
  return { diet: d, allergens: canonicalAllergens([...base.allergens, ...allergens]) };
}

/**
 * Sentences like "it's tree-nut free" about an allergen nobody asked to avoid. The server only guarantees the allergens
 * in `avoided`, so any other claim is the model's guess, and a wrong one is dangerous.
 */
export function dropUnverifiedClaims(text: string, avoided: string[]): string {
  const claim = /\b(tree[- ]nut|[a-z]+)[- ]free\b|\b(?:free of|free from|no|without|(?:doesn't|does not|don't) (?:contain|have)(?: any)?)\s+(tree[- ]nuts?|[a-z]+)/gi;
  return text.split(/(?<=[.!?])(?=\s)/).filter((s) => ![...s.matchAll(claim)].some((m) =>
    canonicalAllergens([(m[1] ?? m[2]).replace("-", " ")]).some((a) => a in ALLERGEN_WORDS && !avoided.includes(a)))).join("").trim();
}

/** Restrictions stated in the user's own message, so they hold even if the model forgets to pass them on. */
export function constraintsFromText(message: string): { diet?: Diet; allergens: string[] } {
  const t = message.toLowerCase();
  const found: string[] = [];
  // "allergic to paneer" means dairy; "no paneer" is only a dislike, so there just the class names count
  const CLASS = /^(?:peanuts?|groundnuts?|nuts?|cashews?|almonds?|dairy|milk|lactose|gluten|wheat|eggs?|soya?|fish|shellfish|prawns?|sesame|mustard)$/;
  const add = (w: string, strict: boolean) => { if (canonicalAllergen(w) in ALLERGEN_WORDS && (!strict || CLASS.test(w))) found.push(w); };
  for (const m of t.matchAll(/\b(no|without|avoid|allergic to|allergy to|allergies? ?:|bina)\s+((?:[a-z]+(?:\s*(?:,|&|and|or|aur)\s*)?){1,4})/g))
    for (const w of m[2].split(/[\s,&]+/)) add(w, !m[1].startsWith("allerg"));
  for (const m of t.matchAll(/\b([a-z]+)(?:[- ]free| allergy| intoleran\w*)\b/g)) add(m[1], false);
  const diet: Diet | undefined =
    /\bjain\b/.test(t) ? "jain"
    : /\b(?:i'?m|i am|we'?re|we are|main|hum|strictly|pure|only)\s+(?:a\s+|pure\s+|strictly\s+)*(?:veg|vegetarian|vegetarians|shakahari)\b(?!\s*(?:and|or|&)\s*non)/.test(t) ? "veg"
    : /\beggetarian\b/.test(t) ? "eggetarian" : undefined;
  return { diet, allergens: canonicalAllergens(found) };
}
