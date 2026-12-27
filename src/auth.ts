import { AppError, type Diet, type Env, type User } from "./types.ts";
import { canonicalAllergens } from "./guard.ts";

const DAY = 86_400_000;
const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b as ArrayBuffer), (x) => x.toString(16).padStart(2, "0")).join("");
const enc = new TextEncoder();
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const randomId = (prefix: string, bytes = 16) => `${prefix}_${hex(crypto.getRandomValues(new Uint8Array(bytes)))}`;

async function pbkdf2(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  // 100k is the most the Workers runtime allows
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256));
}
async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${hex(salt)}:${await pbkdf2(password, salt)}`;
}
async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  const got = await pbkdf2(password, Uint8Array.from(salt.match(/../g)!, (h) => parseInt(h, 16)));
  return crypto.subtle.timingSafeEqual(enc.encode(got), enc.encode(hash));
}

export async function issueToken(env: Env, userId: string, kind: "session" | "mcp", days = 7) {
  const token = randomId(kind === "mcp" ? "twg" : "ses", 32);
  await env.DB.prepare("INSERT INTO tokens (hash, user_id, kind, expires_at) VALUES (?,?,?,?)")
    .bind(await sha256(token), userId, kind, Date.now() + days * DAY).run();
  return token;
}

type UserRow = Omit<User, "allergens"> & { allergens: string; password_hash: string | null };
const toUser = ({ password_hash: _, ...r }: UserRow): User => ({ ...r, allergens: JSON.parse(r.allergens) });

/** Bearer token (MCP clients, evals) or the HttpOnly session cookie (web app). */
export async function authenticate(env: Env, req: Request, bearerOnly = false): Promise<User> {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1]
    ?? (bearerOnly ? undefined : req.headers.get("cookie")?.match(/(?:^|;\s*)session=([^;]+)/)?.[1]);
  const row = token && await env.DB.prepare(
    "SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ? AND t.expires_at > ?",
  ).bind(await sha256(token), Date.now()).first<UserRow>();
  if (!row) throw new AppError("UNAUTHORIZED", "Missing, invalid or expired token.", 401);
  return toUser(row);
}

export interface ProfileInput { name?: unknown; address?: unknown; city?: unknown; diet?: unknown; allergens?: unknown; budget?: unknown }

async function cleanProfile(env: Env, p: ProfileInput) {
  const bad = (m: string): never => { throw new AppError("INVALID_PROFILE", m); };
  const diet = String(p.diet ?? "nonveg").toLowerCase().replace(/[^a-z]/g, "").replace("vegetarian", "veg") as Diet;
  if (!["veg", "jain", "eggetarian", "nonveg"].includes(diet)) bad("diet must be veg, jain, eggetarian or nonveg.");
  const allergens = p.allergens ?? [];
  if (!Array.isArray(allergens) || allergens.length > 20 || allergens.some((a) => typeof a !== "string" || a.length > 40)) bad("allergens must be a list of up to 20 short strings.");
  const budget = Math.round(Number(p.budget ?? 500));
  if (!(budget >= 1 && budget <= 100_000)) bad("budget must be between 1 and 100000.");
  // The user's location is the centre of their city's restaurants; the dataset covers only these cities.
  const asked = String(p.city ?? "").trim();
  const { results } = await env.DB.prepare("SELECT city, AVG(lat) lat, AVG(lng) lng FROM restaurants GROUP BY city ORDER BY COUNT(*) DESC, city")
    .all<{ city: string; lat: number; lng: number }>();
  const alias: Record<string, string> = { bangalore: "bengaluru", bengaluru: "bangalore", bombay: "mumbai", madras: "chennai", calcutta: "kolkata", "new delhi": "delhi", gurgaon: "gurugram" };
  const key = asked.toLowerCase();
  const loc = asked ? results.find((c) => [key, alias[key]].includes(c.city.toLowerCase())) : results[0];
  if (!loc) bad(`Twiggy delivers in: ${results.map((c) => c.city).join(", ")}.`);
  return {
    name: String(p.name ?? "Guest").trim().slice(0, 80) || "Guest", address: String(p.address ?? "").trim().slice(0, 300),
    ...loc!, diet, allergens: canonicalAllergens(allergens as string[]), budget,
  };
}

async function insertUser(env: Env, p: ProfileInput, email: string | null, passwordHash: string | null) {
  const c = await cleanProfile(env, p), id = randomId("usr");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id,email,password_hash,name,address,city,lat,lng,diet,allergens,budget,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, email, passwordHash, c.name, c.address, c.city, c.lat, c.lng, c.diet, JSON.stringify(c.allergens), c.budget, Date.now()),
    env.DB.prepare("INSERT INTO carts (user_id) VALUES (?)").bind(id),
  ]);
  return id;
}

export const createEvalUser = async (env: Env, p: ProfileInput) =>
  issueToken(env, await insertUser(env, { name: "Eval user", address: "Test address", ...p }, null, null), "mcp");

export async function signUp(env: Env, b: ProfileInput & { email?: unknown; password?: unknown }) {
  const email = String(b.email ?? "").trim().toLowerCase(), password = String(b.password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new AppError("INVALID_EMAIL", "Enter a valid email address.");
  if (password.length < 8 || password.length > 200) throw new AppError("WEAK_PASSWORD", "Use a password of at least 8 characters.");
  if (!String(b.address ?? "").trim()) throw new AppError("INVALID_PROFILE", "Enter a delivery address.");
  try {
    return await issueToken(env, await insertUser(env, b, email, await hashPassword(password)), "session");
  } catch (e) {
    if (String(e).includes("UNIQUE")) throw new AppError("EMAIL_TAKEN", "That email already has an account. Log in instead.", 409);
    throw e;
  }
}

export async function logIn(env: Env, b: { email?: unknown; password?: unknown }) {
  const email = String(b.email ?? "").trim().toLowerCase();
  const fails = await env.DB.prepare("SELECT COUNT(*) n FROM login_failures WHERE email = ? AND at > ?").bind(email, Date.now() - 900_000).first<number>("n");
  if (fails! >= 8) throw new AppError("TOO_MANY_ATTEMPTS", "Too many failed attempts. Try again in 15 minutes.", 429);
  const row = await env.DB.prepare("SELECT id, password_hash FROM users WHERE email = ?").bind(email).first<{ id: string; password_hash: string }>();
  // Hash even when the account doesn't exist, so response time doesn't reveal which emails are registered.
  const ok = await verifyPassword(String(b.password ?? "").slice(0, 200), row?.password_hash ?? `${"00".repeat(16)}:${"0".repeat(64)}`);
  if (!row || !ok) {
    await env.DB.prepare("INSERT INTO login_failures (email, at) VALUES (?,?)").bind(email, Date.now()).run();
    throw new AppError("BAD_LOGIN", "Wrong email or password.", 401);
  }
  return issueToken(env, row.id, "session");
}

export async function updateProfile(env: Env, user: User, p: ProfileInput) {
  const c = await cleanProfile(env, { ...user, ...p });
  await env.DB.prepare("UPDATE users SET name=?, address=?, city=?, lat=?, lng=?, diet=?, allergens=?, budget=? WHERE id=?")
    .bind(c.name, c.address, c.city, c.lat, c.lng, c.diet, JSON.stringify(c.allergens), c.budget, user.id).run();
}

export const logOut = async (env: Env, req: Request) => {
  const t = req.headers.get("cookie")?.match(/(?:^|;\s*)session=([^;]+)/)?.[1];
  if (t) await env.DB.prepare("DELETE FROM tokens WHERE hash = ?").bind(await sha256(t)).run();
};
