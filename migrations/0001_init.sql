CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,                       -- NULL for eval users
  password_hash TEXT,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT NOT NULL DEFAULT '[]',    -- JSON array, canonical names
  budget INTEGER NOT NULL DEFAULT 500 CHECK (budget > 0),
  created_at INTEGER NOT NULL
);
-- Only SHA-256 hashes of tokens are stored; a database leak exposes no usable credential.
CREATE TABLE tokens (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('session','mcp')),
  expires_at INTEGER NOT NULL
);
CREATE TABLE login_failures (email TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX login_failures_email ON login_failures(email, at);

CREATE TABLE restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  cuisine TEXT NOT NULL,
  rating REAL NOT NULL,
  is_open INTEGER NOT NULL,                -- the live switch: decides whether orders are taken
  open_hours TEXT NOT NULL,                -- shown to the user, not enforced
  price_band INTEGER NOT NULL,
  description TEXT NOT NULL                -- untrusted: never leaves the database
);
CREATE INDEX restaurants_city ON restaurants(city);
CREATE TABLE dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  is_jain INTEGER NOT NULL,
  spice INTEGER NOT NULL,                  -- 0 to 5
  price INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL,
  rating REAL NOT NULL,
  allergens TEXT NOT NULL                  -- JSON array, canonical names
);
CREATE INDEX dishes_restaurant ON dishes(restaurant_id, price);

CREATE TABLE carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id),
  version INTEGER NOT NULL DEFAULT 0,      -- bumped on every change; confirmations pin it
  avoid_allergens TEXT NOT NULL DEFAULT '[]', -- "no peanuts" for this order only
  diet TEXT                                -- stricter diet for this order only
);
CREATE TABLE cart_items (
  user_id TEXT NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  added_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE group_links (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE confirmations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_version INTEGER NOT NULL,
  total INTEGER NOT NULL,
  challenged_at INTEGER,                   -- above ₹2,000: when the second yes was asked for
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  order_id TEXT
);
CREATE INDEX confirmations_user ON confirmations(user_id, expires_at);
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES confirmations(id),
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  items TEXT NOT NULL,                     -- JSON snapshot: prices must not drift after ordering
  total INTEGER NOT NULL,
  eta_minutes INTEGER NOT NULL,
  placed_at INTEGER NOT NULL,
  cancelled_at INTEGER
);
CREATE INDEX orders_user ON orders(user_id, placed_at);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',           -- dishes found that turn: context for the model, not shown
  confirmation_id TEXT,                    -- the preview this message asked about; a plain "yes" answers it
  at INTEGER NOT NULL
);
CREATE INDEX messages_user ON messages(user_id, id);
