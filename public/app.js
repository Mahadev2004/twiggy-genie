import { $, api, el, events, rs, vegMark } from "/common.js";

const DIETS = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
const ALLERGENS = { peanut: "Peanut", tree_nut: "Tree nuts", dairy: "Dairy", gluten: "Gluten", egg: "Egg", soy: "Soy", fish: "Fish", shellfish: "Shellfish" };
const STATUS = { PLACED: "Order placed", ACCEPTED: "Accepted by the restaurant", PREPARING: "Being prepared", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled" };
let user, busy = false, speakAloud = false, tracking;

// ---------- sign in ----------
const cities = await api("/cities").catch(() => []);
for (const box of document.querySelectorAll("[data-profile]")) box.replaceWith(
  el("div", { class: "pair" },
    el("label", {}, "City ", el("select", { name: "city" }, cities.map((c) => el("option", {}, c)))),
    el("label", {}, "Usual budget, ₹ ", el("input", { name: "budget", type: "number", min: 1, max: 100000, value: 500, required: true }))),
  el("label", {}, "Diet ", el("select", { name: "diet" }, Object.entries(DIETS).map(([v, t]) => el("option", { value: v }, t)))),
  el("fieldset", {}, el("legend", {}, "Allergies"), Object.entries(ALLERGENS).map(([v, t]) => el("label", { class: "check" }, el("input", { type: "checkbox", name: "allergens", value: v }), t))));
const readForm = (form) => { const f = new FormData(form); return { ...Object.fromEntries(f), budget: Number(f.get("budget")), allergens: f.getAll("allergens") }; };

let signingUp = true;
$("#auth-switch").onclick = () => {
  signingUp = !signingUp;
  $("#signup-fields").hidden = !signingUp;
  for (const i of $("#signup-fields").querySelectorAll("input, select")) i.disabled = !signingUp;
  $("#auth-title").textContent = signingUp ? "Create your account" : "Log in";
  $("#auth-submit").textContent = signingUp ? "Create account" : "Log in";
  $("#auth-switch").textContent = signingUp ? "I already have an account" : "Create an account instead";
  $("#auth-form [name=password]").autocomplete = signingUp ? "new-password" : "current-password";
};
$("#auth-form").onsubmit = async (e) => {
  e.preventDefault();
  const error = $(".error", e.target), button = $("#auth-submit");
  error.textContent = ""; button.disabled = true;
  try { await api(signingUp ? "/signup" : "/login", readForm(e.target)); await start(); }
  catch (err) { error.textContent = err.message; }
  button.disabled = false;
};
$("#logout").onclick = async () => { await api("/logout", {}); location.reload(); };

async function start() {
  try { user = await api("/profile"); }
  catch (e) { $("#auth").hidden = false; $("#app").hidden = true; if (e.status !== 401) $("#auth .error").textContent = e.message; return; }
  $("#auth").hidden = true; $("#app").hidden = false;
  const [history, cart, orders] = await Promise.all([api("/chat"), api("/cart"), api("/orders")]);
  $("#log").replaceChildren();
  bubble("assistant", `Hi ${user.name.split(" ")[0]}. What would you like to eat?`);
  for (const m of history) bubble(m.role, m.content);
  renderCart(cart); chips(orders);
  if (orders[0]) orders[0].status === "DELIVERED" || orders[0].status === "CANCELLED" ? renderOrder(orders[0]) : track(orders[0], false);
  $("#message").focus();
}

// ---------- chat ----------
const log = $("#log");
const scroll = () => log.scrollTo({ top: log.scrollHeight });
function bubble(role, text = "") { const b = el("div", { class: `msg ${role}` }, text); log.append(b); scroll(); return b; }

function chips(orders = []) {
  const h = new Date().getHours();
  const byTime = h < 11 ? ["Idli or dosa for breakfast", "A light upma under 200"] : h < 16 ? ["A quick lunch in 35 minutes", "A healthy bowl for lunch"] : h < 19 ? ["Chaat for an evening snack", "Something sweet under 200"] : ["Biryani for dinner", "Kuch spicy, 300 se kam"];
  const usual = orders.some((o) => o.status !== "CANCELLED") ? ["Order my usual"] : [];
  $("#chips").replaceChildren(...[...usual, ...byTime].map((t) => el("button", { type: "button", onclick: () => send(t) }, t)));
}

$("#composer").onsubmit = (e) => { e.preventDefault(); send($("#message").value); };
async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  busy = true; $("#send").disabled = true; $("#message").value = "";
  document.querySelectorAll(".yes").forEach((b) => b.remove());
  bubble("user", text);
  const trace = el("details", { class: "trace", hidden: true }, el("summary", {}, "Working")), steps = el("ol");
  trace.append(steps); log.append(trace);
  const out = bubble("assistant"); out.classList.add("typing");
  let reply = "", previewed = false;
  try {
    const res = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text }) });
    if (!res.ok) throw new Error((await res.json()).error.message);
    for await (const { event, data } of events(res)) {
      if (event === "text") { reply += data.text; out.textContent = reply.trim(); out.classList.remove("typing"); }
      else if (event === "reset") { reply = ""; out.textContent = ""; }
      else if (event === "tool_call") {
        trace.hidden = false; $("summary", trace).textContent = `${steps.children.length + 1} ${steps.children.length ? "steps" : "step"}`;
        steps.append(el("li", { id: data.id }, el("code", {}, data.name), el("span", { class: "args" }, Object.entries(data.args).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join(" · ")), el("span", { class: "result" }, "Running")));
      } else if (event === "tool_result") {
        const li = [...steps.children].find((x) => x.id === data.id); li.removeAttribute("id");
        li.classList.add(data.ok ? "ok" : "refused"); $(".result", li).textContent = `${data.summary} (${(data.ms / 1000).toFixed(1)}s)`;
      } else if (event === "cart") renderCart(data);
      else if (event === "preview") previewed = true;
      else if (event === "order") { track(data); chips([data]); }
      else if (event === "error") throw new Error(data.message);
      scroll();
    }
    if (previewed || /say yes once more/i.test(reply)) out.after(el("button", { class: "primary yes", onclick: () => send("yes") }, previewed ? "Yes, order it" : "Yes, I'm sure"));
    if (speakAloud) { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(reply); u.lang = "en-IN"; speechSynthesis.speak(u); }
  } catch (e) { out.classList.add("failed"); out.textContent = e.message; renderCart(await api("/cart").catch(() => null)); }
  out.classList.remove("typing"); busy = false; $("#send").disabled = false; scroll(); $("#message").focus();
}

// ---------- voice ----------
const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
if (!Recognition) $("#mic").hidden = true;
else $("#mic").onclick = () => {
  const r = new Recognition(), mic = $("#mic");
  r.lang = "en-IN"; r.interimResults = true;
  r.onresult = (e) => { $("#message").value = [...e.results].map((x) => x[0].transcript).join(""); if (e.results[e.results.length - 1].isFinal) send($("#message").value); };
  r.onerror = (e) => { if (e.error === "not-allowed") bubble("assistant", "Allow the microphone in your browser to speak your order."); };
  r.onend = () => { mic.textContent = "Speak"; mic.disabled = false; };
  mic.textContent = "Listening"; mic.disabled = true; r.start();
};
if (!("speechSynthesis" in window)) $("#speak").hidden = true;
$("#speak").onclick = (e) => { speakAloud = !speakAloud; if (!speakAloud) speechSynthesis.cancel(); e.target.setAttribute("aria-pressed", speakAloud); e.target.textContent = `Read aloud: ${speakAloud ? "on" : "off"}`; };

// ---------- cart ----------
let shownVersion;
function renderCart(cart) {
  if (!cart) return;
  shownVersion = cart.version;
  const set = (i, quantity) => async () => {
    try { renderCart(await api("/cart/items", { dish_id: i.dish_id, quantity, mode: "set" })); } catch (e) { $("#cart .error").textContent = e.message; }
  };
  const avoid = cart.constraints.allergens.map((a) => a.replace("_", " "));
  $("#cart").replaceChildren(
    el("h2", {}, "Cart"),
    el("p", { class: "rules" }, `${DIETS[cart.constraints.diet]}${avoid.length ? `, no ${avoid.join(", ")}` : ""}`),
    ...(cart.items.length ? [
      el("p", { class: "from" }, cart.restaurant.name),
      el("ul", {}, cart.items.map((i) => el("li", {}, vegMark(i.veg_type), el("span", { class: "name" }, i.name, i.allergens.length > 0 && el("small", {}, `Contains ${i.allergens.join(", ").replaceAll("_", " ")}`), i.added_by && el("small", {}, `Added by ${i.added_by}`)),
        el("span", { class: "qty" }, el("button", { "aria-label": `One less ${i.name}`, onclick: set(i, i.quantity - 1) }, "−"), String(i.quantity), el("button", { "aria-label": `One more ${i.name}`, disabled: i.quantity >= 20, onclick: set(i, i.quantity + 1) }, "+")),
        el("span", { class: "amount" }, rs(i.line_total))))),
      el("p", { class: "total" }, el("span", {}, "Total"), el("strong", {}, rs(cart.total))),
      el("p", { class: "eta" }, `About ${cart.eta_minutes} minutes to ${user.address || user.city}`),
      ...cart.problems.map((p) => el("p", { class: "error" }, p)),
      el("button", { class: "primary", onclick: checkout }, "Review and order"),
    ] : [el("p", { class: "empty" }, "Nothing here yet. Tell Genie what you want.")]),
    el("p", { class: "error", role: "alert" }),
    el("button", { class: "link", onclick: share }, "Let friends add dishes"));
}
async function checkout() {
  const err = $("#cart .error[role=alert]");
  try {
    const p = await api("/orders/preview", {});
    const place = async (extra = {}) => track(await api("/orders", { confirmation_id: p.confirmation_id, ...extra }));
    if (!confirm(`Order ${p.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} from ${p.restaurant.name} for ${rs(p.total)}?\nDeliver to: ${p.deliver_to}${p.warnings.length ? `\n${p.warnings.join("\n")}` : ""}`)) return;
    try { await place(); }
    catch (e) { if (!p.needs_second_confirmation || !confirm(`This order is ${rs(p.total)}, above ₹2,000. Place it anyway?`)) throw e; await place({ confirm_high_value: true }); }
    renderCart(await api("/cart"));
  } catch (e) { err.textContent = e.message; }
}
async function share(e) {
  try {
    const { url } = await api("/group", {});
    await navigator.clipboard.writeText(url).catch(() => {});
    e.target.replaceWith(el("p", { class: "hint" }, "Link copied. Friends can add dishes for 3 hours; only you can order. ", el("a", { href: url, target: "_blank", rel: "noopener" }, "Open link")));
  } catch (err) { $("#cart .error[role=alert]").textContent = err.message; }
}
// Friends add dishes from their own screens
setInterval(async () => {
  if (!user || busy || document.hidden) return;
  const cart = await api("/cart").catch(() => null);
  if (cart?.version !== shownVersion) renderCart(cart);
}, 15000);

// ---------- live tracking ----------
function track(order, announce = true) {
  tracking?.close();
  renderOrder(order);
  tracking = new EventSource(`/api/orders/${order.order_id}/events`);
  let last = order.status;
  tracking.addEventListener("order", (e) => {
    const o = JSON.parse(e.data);
    renderOrder(o);
    if (o.status !== last && (announce || o.status !== "PLACED")) bubble("assistant", `${o.restaurant}: ${STATUS[o.status].toLowerCase()}.`).classList.add("update");
    last = o.status;
    if (o.status === "DELIVERED" || o.status === "CANCELLED") tracking.close();
  });
}
function renderOrder(o) {
  const reached = new Set(o.timeline.map((t) => t.status));
  const steps = o.status === "CANCELLED" ? o.timeline.map((t) => t.status) : Object.keys(STATUS).slice(0, 5);
  $("#tracking").replaceChildren(
    el("h2", {}, "Latest order"), el("p", { class: "from" }, `${o.restaurant}, ${rs(o.total)}`),
    el("ol", {}, steps.map((s) => el("li", { class: reached.has(s) ? "done" : "", "aria-current": s === o.status && "step" }, STATUS[s]))),
    o.can_cancel && el("button", { onclick: async (e) => { e.target.disabled = true; try { track(await api(`/orders/${o.order_id}/cancel`, {}), false); } catch (err) { e.target.replaceWith(el("p", { class: "error" }, err.message)); } } }, "Cancel order"));
}

// ---------- dialogs ----------
for (const b of document.querySelectorAll("dialog .close")) b.onclick = () => b.closest("dialog").close();
$("#open-profile").onclick = () => {
  const f = $("#profile-form");
  for (const k of ["name", "address", "city", "budget", "diet"]) f.elements[k].value = user[k];
  for (const c of f.querySelectorAll("[name=allergens]")) c.checked = user.allergens.includes(c.value);
  $(".error", f).textContent = ""; $("#profile-dialog").showModal();
};
$("#profile-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    // keep allergens that have no checkbox, e.g. sesame set through the API
    const p = readForm(e.target); p.allergens.push(...user.allergens.filter((a) => !(a in ALLERGENS)));
    user = await api("/profile", p, "PUT"); renderCart(await api("/cart")); $("#profile-dialog").close();
  } catch (err) { $(".error", e.target).textContent = err.message; }
};
$("#open-mcp").onclick = () => $("#mcp-dialog").showModal();
$("#make-token").onclick = async () => {
  try {
    const { token, url } = await api("/mcp-token", {});
    $("#mcp-config").textContent = JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", `Authorization:\${AUTH}`], env: { AUTH: `Bearer ${token}` } } } }, null, 2);
    $("#copy-mcp").hidden = false;
  } catch (e) { $("#mcp-dialog .error").textContent = e.message; }
};
$("#copy-mcp").onclick = async (e) => { await navigator.clipboard.writeText($("#mcp-config").textContent); e.target.textContent = "Copied"; };

start();
