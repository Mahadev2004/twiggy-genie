export interface Env {
  DB: D1Database;
  AI: Ai;
  ASSETS: Fetcher;
  LLM_MODEL: string;
  LLM_PRICE_IN: string;
  LLM_PRICE_OUT: string;
  /** Optional: any OpenAI-compatible endpoint (Gemini, Groq, OpenRouter) instead of Workers AI. */
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
}

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export interface User {
  id: string; email: string | null; name: string; address: string; city: string;
  lat: number; lng: number; diet: Diet; allergens: string[]; budget: number;
}

/** What a dish is checked against: the profile, tightened by anything said for this order. */
export interface Constraints { diet: Diet; allergens: string[] }

export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg";
  is_jain: number; spice: number; price: number; prep_minutes: number; rating: number; allergens: string[];
}

export interface Restaurant {
  id: string; name: string; city: string; lat: number; lng: number;
  cuisine: string; rating: number; is_open: number; open_hours: string; price_band: number;
}

/** An expected refusal. `code` is part of the API/MCP contract; `message` is safe to show. */
export class AppError extends Error {
  code: string; status: number;
  constructor(code: string, message: string, status = 400) { super(message); this.code = code; this.status = status; }
}
