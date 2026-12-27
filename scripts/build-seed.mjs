// data/*.json -> seed.sql. Re-runnable: rows are upserted, so users and orders survive a re-seed.
import { pbkdf2Sync } from "node:crypto";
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
// The demo login in the README. Public on purpose, like any test account; it holds nothing private.
const salt = "7477696767792d64656d6f2d73616c74";
const hash = `${salt}:${pbkdf2Sync("twiggy-demo", Buffer.from(salt, "hex"), 100_000, 32, "sha256").toString("hex")}`;
const demo = `INSERT INTO users (id,email,password_hash,name,address,city,lat,lng,diet,allergens,budget,created_at)
SELECT 'usr_demo','demo@twiggy.example','${hash}','Demo User','14, 5th Cross, Indiranagar','Bengaluru',AVG(lat),AVG(lng),'veg','["peanut"]',500,0 FROM restaurants WHERE city = 'Bengaluru'
ON CONFLICT DO NOTHING;
INSERT INTO carts (user_id) VALUES ('usr_demo') ON CONFLICT DO NOTHING;`;
writeFileSync(new URL("../seed.sql", import.meta.url), [
  upsert("restaurants", ["id", "name", "city", "lat", "lng", "cuisine", "rating", "is_open", "open_hours", "price_band", "description"],
    restaurants.map((r) => [r.id, r.name, r.city, r.lat, r.lng, r.cuisine, r.rating, r.is_open, r.open_hours, r.price_band, r.description])),
  upsert("dishes", ["id", "restaurant_id", "name", "veg_type", "is_jain", "spice", "price", "prep_minutes", "rating", "allergens"],
    dishes.map((d) => [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.price, d.prep_minutes, d.rating, JSON.stringify(d.allergens)])),
  demo,
].join("\n") + "\n");
console.log(`seed.sql: ${restaurants.length} restaurants, ${dishes.length} dishes`);
