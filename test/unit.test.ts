import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockReason, canonicalAllergens, constraintsFromText, dropUnverifiedClaims, tighten } from "../src/guard.ts";
import { commandFromText, isPlainYes, isVague, limitFromText, quantityFromText } from "../src/agent.ts";
import { statusAt } from "../src/orders.ts";
import type { Dish } from "../src/types.ts";

const dish = (name: string, veg_type: Dish["veg_type"], allergens: string[] = [], is_jain = 0) => ({ name, veg_type, allergens, is_jain }) as Dish;

test("allergen words are normalised", () => {
  assert.deepEqual(canonicalAllergens(["Peanuts", "groundnut", "Lactose", "prawns", "none"]), ["peanut", "dairy", "shellfish"]);
  assert.deepEqual(canonicalAllergens(["nuts"]), ["peanut", "tree_nut"]);
});

test("allergens block by label and by name", () => {
  const code = (d: Dish, allergens: string[]) => blockReason(d, { diet: "nonveg", allergens })?.code;
  assert.equal(code(dish("Bhel Puri", "veg", ["peanut"]), ["peanut"]), "ALLERGEN_BLOCKED");
  assert.equal(code(dish("Fish Fry", "nonveg"), ["fish"]), "ALLERGEN_BLOCKED"); // the dataset has no fish label
  assert.equal(code(dish("Idli Sambar", "veg"), ["peanut", "dairy", "egg"]), undefined);
  assert.equal(code(dish("Kiwi Salad", "veg"), ["kiwi"]), "ALLERGEN_BLOCKED");
});

test("name check adds nothing wrong to the real dataset", () => {
  const dishes = JSON.parse(readFileSync(new URL("../data/dishes.json", import.meta.url), "utf8"));
  const extra = new Set<string>();
  for (const d of dishes) for (const a of ["peanut", "tree_nut", "dairy", "gluten", "egg", "soy", "fish", "shellfish"])
    if (!d.allergens.includes(a) && blockReason({ ...d, is_jain: d.jain_friendly }, { diet: "nonveg", allergens: [a] })) extra.add(`${d.name.split(" (")[0]}:${a}`);
  assert.deepEqual([...extra], ["Fish Fry:fish"]);
});

test("diet matrix", () => {
  const ok = (d: Dish) => (["veg", "jain", "eggetarian", "nonveg"] as const).filter((diet) => !blockReason(d, { diet, allergens: [] }));
  assert.deepEqual(ok(dish("Dal", "veg")), ["veg", "eggetarian", "nonveg"]);
  assert.deepEqual(ok(dish("Idli", "veg", [], 1)), ["veg", "jain", "eggetarian", "nonveg"]);
  assert.deepEqual(ok(dish("Egg Biryani", "egg", ["egg"])), ["eggetarian", "nonveg"]);
  assert.deepEqual(ok(dish("Rogan Josh", "nonveg")), ["nonveg"]);
});

test("an order can tighten the profile but not loosen it", () => {
  assert.equal(tighten({ diet: "veg", allergens: [] }, "nonveg").diet, "veg");
  assert.deepEqual(tighten({ diet: "nonveg", allergens: ["egg"] }, "jain", ["Peanuts"]), { diet: "jain", allergens: ["egg", "peanut"] });
});

test("restrictions are read from the message", () => {
  assert.deepEqual(constraintsFromText("order something spicy, no peanuts, I am vegetarian"), { diet: "veg", allergens: ["peanut"] });
  assert.deepEqual(constraintsFromText("jain food, gluten free"), { diet: "jain", allergens: ["gluten"] });
  assert.deepEqual(constraintsFromText("I am allergic to soy and eggs"), { diet: undefined, allergens: ["soy", "egg"] });
  assert.deepEqual(constraintsFromText("a dinner without dairy under 350").allergens, ["dairy"]);
  assert.deepEqual(constraintsFromText("swap it, no paneer please").allergens, []); // a dislike, not an allergy
  assert.deepEqual(constraintsFromText("egg fried rice please").allergens, []);
});

test("allergen claims the server can't back are removed", () => {
  assert.equal(dropUnverifiedClaims("Added Veg Dum Biryani. It's ₹184 and tree-nut free.", ["soy"]), "Added Veg Dum Biryani.");
  assert.equal(dropUnverifiedClaims("Added idli. It has no peanuts.", ["peanut"]), "Added idli. It has no peanuts.");
  assert.equal(dropUnverifiedClaims("It's nut-free. Enjoy!", ["tree_nut"]), "Enjoy!"); // bare "nut" also claims peanut
  assert.equal(dropUnverifiedClaims("No Chinese places are open. Try dosa?", []), "No Chinese places are open. Try dosa?");
});

test("only a plain yes counts as yes", () => {
  for (const m of ["yes", "Yes please!", "ok, go ahead", "haan kar do", "yes, order it", "yes yes", "confirm", "sure, place the order"]) assert.ok(isPlainYes(m), m);
  for (const m of ["yes but make it two", "no", "yes to dessert too", "ok what else is there", "", "not ok", "yesterday's order"]) assert.ok(!isPlainYes(m), m);
});

test("commands", () => {
  assert.equal(commandFromText("Cancel my order please"), "cancel");
  assert.equal(commandFromText("where is my order?"), "track");
  assert.equal(commandFromText("order my usual"), "usual");
  assert.equal(commandFromText("My usual from Chaat Hub 1"), "usual");
  for (const m of ["cancel the dosa", "order biryani", "not my usual, something new", "don't cancel my order"]) assert.equal(commandFromText(m), undefined, m);
});

test("quantity edits", () => {
  assert.equal(quantityFromText("make it two"), 2);
  assert.equal(quantityFromText("Yes, but make it 3 please."), 3);
  for (const m of ["make it spicy", "make it two and add a lassi", "make it 0", "make it 50"]) assert.equal(quantityFromText(m), undefined, m);
});

test("vague requests are recognised", () => {
  for (const m of ["something nice", "I'm hungry", "order food please", "kuch accha khana hai"]) assert.ok(isVague(m), m);
  for (const m of ["something spicy", "my usual", "make it two", "biryani", "a light lunch"]) assert.ok(!isVague(m), m);
});

test("price limits are read, times are not", () => {
  assert.equal(limitFromText("something spicy under 300 that arrives in 30 minutes"), 300);
  assert.equal(limitFromText("under ₹1,200 please"), 1200);
  assert.equal(limitFromText("kuch spicy, 300 se kam"), 300);
  assert.equal(limitFromText("deliver within 30 minutes"), undefined);
  assert.equal(limitFromText("within 45 min under 250"), 250);
  assert.equal(limitFromText("under 300 per person"), undefined);
});

test("order lifecycle", () => {
  assert.deepEqual([0, 30, 90, 180, 300, 9999].map((s) => statusAt(0, null, s * 1000)), ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "DELIVERED"]);
  assert.equal(statusAt(0, 5000, 9e6), "CANCELLED");
});
