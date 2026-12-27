export const $ = (s, root = document) => root.querySelector(s);
export const rs = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

/** el("p", {class: "x"}, "text", child). Strings become text nodes, so server and model text can't inject HTML. */
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith("on") ? n.addEventListener(k.slice(2), v) : v !== false && v != null && n.setAttribute(k, v === true ? "" : v);
  n.append(...kids.flat().filter((k) => k != null && k !== false));
  return n;
}

export async function api(path, data, method = data ? "POST" : "GET") {
  const res = await fetch(`/api${path}`, { method, headers: data ? { "content-type": "application/json" } : {}, body: data && JSON.stringify(data) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(json?.error?.message ?? "Couldn't reach Twiggy. Check your connection and try again."), { status: res.status });
  return json;
}

/** Yields {event, data} from a server-sent event response. */
export async function* events(res) {
  let buffer = "";
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const blocks = (buffer += value).split("\n\n");
    buffer = blocks.pop();
    for (const b of blocks) yield { event: b.match(/^event: (.*)$/m)[1], data: JSON.parse(b.match(/^data: (.*)$/m)[1]) };
  }
}
export const vegMark = (type) => el("span", { class: `veg ${type}`, role: "img", "aria-label": { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" }[type] });
