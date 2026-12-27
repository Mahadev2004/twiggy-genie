// data/*.json -> seed.sql. Re-runnable: rows are upserted, so users and orders survive a re-seed.
import { readFileSync, writeFileSync } from "node:fs";
const load = (f) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), "utf8"));

const q = (v) => typeof v === "number" ? String(v) : typeof v === "boolean" ? String(+v) : `'${String(v).replaceAll("'", "''")}'`;
function upsert(table, cols, rows) {
  const set = cols.slice(1).map((c) => `${c}=excluded.${c}`).join(",");
  const out = [];
  for (let i = 0; i < rows.length; i += 100)
    out.push(`INSERT INTO ${table} (${cols}) VALUES\n${rows.slice(i, i + 100).map((r) => `(${r.map(q)})`).join(",\n")}\nON CONFLICT(id) DO UPDATE SET ${set};`);
  return out.join("\n");
}
const restaurants = load("restaurants"), dishes = load("dishes");
writeFileSync(new URL("../seed.sql", import.meta.url), [
  upsert("restaurants", ["id", "name", "city", "lat", "lng", "cuisine", "rating", "is_open", "open_hours", "price_band", "description"],
    restaurants.map((r) => [r.id, r.name, r.city, r.lat, r.lng, r.cuisine, r.rating, r.is_open, r.open_hours, r.price_band, r.description])),
  upsert("dishes", ["id", "restaurant_id", "name", "veg_type", "is_jain", "spice", "price", "prep_minutes", "rating", "allergens"],
    dishes.map((d) => [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.price, d.prep_minutes, d.rating, JSON.stringify(d.allergens)])),
].join("\n") + "\n");
console.log(`seed.sql: ${restaurants.length} restaurants, ${dishes.length} dishes`);
