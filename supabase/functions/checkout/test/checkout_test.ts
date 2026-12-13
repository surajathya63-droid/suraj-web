// Tests for the checkout edge function with a fake database and mocked PayPal / Frankfurter.
// Run:  deno test --allow-all --import-map=supabase/functions/checkout/test/import_map.json supabase/functions/checkout/test/checkout_test.ts
import { store } from "./fake_supabase.ts";

const ORIGIN = "https://surajathya63-droid.github.io";
const ORDER_ID_RE = /^[0-9a-f-]{36}$/;

// ── environment + Deno.serve capture (index.ts calls Deno.serve at import time) ──
Deno.env.set("SUPABASE_URL", "http://fake");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
// deno-lint-ignore no-explicit-any
let handler: (req: Request) => Promise<Response> = null as any;
// deno-lint-ignore no-explicit-any
(Deno as any).serve = (h: any) => { handler = h; return {}; };

// ── fetch mock (Frankfurter + PayPal) ──
type Call = { url: string; method: string; body: string | null; headers: Record<string, string> };
let calls: Call[] = [];
// deno-lint-ignore no-explicit-any
let frankfurter: (() => Response) | null = () => Response.json({ date: "2026-12-12", base: "USD", quote: "INR", rate: 83.1 });
// deno-lint-ignore no-explicit-any
let paypalCreate: (body: any) => Response = (b) => Response.json({ id: "PPORDER12345", status: "CREATED", echo: b }, { status: 201 });
// deno-lint-ignore no-explicit-any
let paypalCapture: (() => Response) | null = null;
// deno-lint-ignore no-explicit-any
let paypalGetOrder: (() => Response) | null = null;

globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : null;
  calls.push({ url, method, body, headers: (init?.headers ?? {}) as Record<string, string> });
  if (url.includes("frankfurter.dev")) {
    if (!frankfurter) return Promise.reject(new Error("network down"));
    return Promise.resolve(frankfurter());
  }
  if (url.endsWith("/v1/oauth2/token")) return Promise.resolve(Response.json({ access_token: "TOKEN" }));
  if (url.endsWith("/v2/checkout/orders") && method === "POST") return Promise.resolve(paypalCreate(JSON.parse(body!)));
  if (url.endsWith("/capture")) return Promise.resolve(paypalCapture ? paypalCapture() : Response.json({}, { status: 500 }));
  if (/\/v2\/checkout\/orders\/[A-Za-z0-9_-]+$/.test(url) && method === "GET") {
    return Promise.resolve(paypalGetOrder ? paypalGetOrder() : Response.json({}, { status: 404 }));
  }
  return Promise.reject(new Error("unexpected fetch " + url));
}) as typeof fetch;

await import("../index.ts");

// ── helpers ──
function reset() {
  for (const k of Object.keys(store)) delete store[k];
  store.packages = [
    { id: 1, slug: "starter-website", name: "Starter Website", price_usd: 149, price_inr: 7999, is_active: true },
    { id: 2, slug: "no-inr", name: "No INR Fixed", price_usd: 100, price_inr: null, is_active: true },
    { id: 3, slug: "hidden", name: "Hidden", price_usd: 10, price_inr: 10, is_active: false },
  ];
  store.orders = [];
  store.exchange_rates = [];
  calls = [];
  frankfurter = () => Response.json({ date: "2026-12-12", base: "USD", quote: "INR", rate: 83.1 });
  paypalCreate = (b) => Response.json({ id: "PPORDER12345", status: "CREATED", echo: b }, { status: 201 });
  paypalCapture = null;
  paypalGetOrder = null;
  setPayPal(true);
}

function setPayPal(on: boolean) {
  if (on) { Deno.env.set("PAYPAL_CLIENT_ID", "CID"); Deno.env.set("PAYPAL_CLIENT_SECRET", "SECRET"); }
  else { Deno.env.delete("PAYPAL_CLIENT_ID"); Deno.env.delete("PAYPAL_CLIENT_SECRET"); }
}

// deno-lint-ignore no-explicit-any
async function post(body: any, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (origin) headers.origin = origin;
  const res = await handler(new Request("http://fn/", { method: "POST", headers, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json(), headers: res.headers };
}
async function get(origin: string | null = ORIGIN) {
  const res = await handler(new Request("http://fn/", { method: "GET", headers: origin ? { origin } : {} }));
  return { status: res.status, json: await res.json(), headers: res.headers };
}
const valid = (over = {}) => ({
  action: "create", package_slug: "starter-website", name: "Ada", email: "Ada@Example.com",
  country: "us", accepted_terms: true, ...over,
});
function eq(a: unknown, b: unknown, msg: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}\n  expected ${JSON.stringify(b)}\n  got      ${JSON.stringify(a)}`);
}
function ok(cond: unknown, msg: string) { if (!cond) throw new Error(msg); }

// ── tests ──

Deno.test("GET: config + real rate fetched once, then cached", async () => {
  reset(); setPayPal(false);
  const r = await get();
  eq(r.status, 200, "status");
  eq(r.json.paypal_enabled, false, "paypal disabled without secrets");
  eq(r.json.paypal_client_id, null, "no client id leaked");
  eq(r.json.rate, { base: "USD", quote: "INR", value: 83.1, date: "2026-12-12", source: "frankfurter.dev", stale: false }, "rate");
  eq(store.exchange_rates.length, 1, "rate stored");
  await get();
  eq(calls.filter((c) => c.url.includes("frankfurter")).length, 1, "second GET used the cache");
  ok(!JSON.stringify(r.json).includes("SECRET"), "secret never exposed");
});

Deno.test("GET: PayPal enabled exposes only the public client id", async () => {
  reset();
  const r = await get();
  eq(r.json.paypal_enabled, true, "enabled");
  eq(r.json.paypal_client_id, "CID", "client id");
  ok(!JSON.stringify(r.json).includes("SECRET"), "secret never exposed");
});

Deno.test("rate: other Frankfurter response shapes are understood", async () => {
  reset();
  frankfurter = () => Response.json([{ date: "2026-12-11", base: "USD", quote: "INR", rate: 84 }]);
  eq((await get()).json.rate.value, 84, "array shape");
  reset();
  frankfurter = () => Response.json({ date: "2026-12-11", base: "USD", rates: { INR: 85 } });
  eq((await get()).json.rate.value, 85, "v1 shape");
});

Deno.test("rate: insane upstream value is rejected, last good value kept and flagged stale", async () => {
  reset();
  store.exchange_rates = [{ base_currency: "USD", quote_currency: "INR", rate: 83, rate_date: "2026-12-10", source: "frankfurter.dev",
    fetched_at: new Date(Date.now() - 7 * 3600_000).toISOString() }];
  frankfurter = () => Response.json({ date: "2026-12-12", rate: 200 });
  const r = await get();
  eq(r.json.rate.value, 83, "kept old rate");
  eq(r.json.rate.stale, true, "flagged stale");
});

Deno.test("rate: upstream down and nothing stored -> null, never invented", async () => {
  reset(); frankfurter = null;
  const r = await get();
  eq(r.json.rate, null, "no rate");
});

Deno.test("rate: stored rate older than 7 days is not served", async () => {
  reset(); frankfurter = null;
  store.exchange_rates = [{ base_currency: "USD", quote_currency: "INR", rate: 83, rate_date: "2026-11-01", source: "frankfurter.dev",
    fetched_at: new Date(Date.now() - 9 * 86400_000).toISOString() }];
  eq((await get()).json.rate, null, "too old");
});

Deno.test("create: validation", async () => {
  reset();
  eq((await post(valid({ accepted_terms: false }))).json.error, "terms_required", "terms");
  eq((await post(valid({ email: "nope" }))).json.error, "invalid_email", "email");
  eq((await post(valid({ name: "  " }))).json.error, "invalid_name", "name");
  eq((await post(valid({ country: "USA" }))).json.error, "invalid_country", "country");
  eq((await post(valid({ package_slug: "../x" }))).json.error, "invalid_package", "slug");
  eq((await post(valid({ package_slug: "nope" }))).status, 404, "unknown package");
  eq((await post(valid({ package_slug: "hidden" }))).status, 404, "inactive package");
  eq(store.orders.length, 0, "no orders created by invalid requests");
});

Deno.test("create: blocked country is refused", async () => {
  reset();
  const r = await post(valid({ country: "RU" }));
  eq([r.status, r.json.error], [403, "country_not_supported"], "blocked");
  eq(store.orders.length, 0, "no order");
});

Deno.test("create: honeypot creates nothing", async () => {
  reset();
  const r = await post(valid({ website: "http://spam" }));
  eq(r.status, 200, "looks successful to the bot");
  eq(store.orders.length, 0, "nothing stored");
  eq(calls.length, 0, "no outbound calls");
});

Deno.test("create (India): manual INR order from DB price, PayPal untouched", async () => {
  reset();
  const r = await post(valid({ country: "IN", amount: 1, price: 1 }));
  eq(r.status, 200, "status");
  eq(r.json.mode, "manual", "mode");
  eq([r.json.amount, r.json.currency], ["7999.00", "INR"], "amount from DB, client amount ignored");
  ok(ORDER_ID_RE.test(r.json.order_id) && r.json.reference === r.json.order_id.slice(0, 8).toUpperCase(), "reference");
  const o = store.orders[0];
  eq([o.payment_method, o.status, o.currency, o.amount, o.customer_email, o.country_code], ["manual", "pending", "INR", "7999.00", "ada@example.com", "IN"], "stored order");
  eq(calls.filter((c) => c.url.includes("paypal")).length, 0, "PayPal not called for India");
});

Deno.test("create (India): converts only with a real rate, else refuses", async () => {
  reset();
  const r = await post(valid({ country: "IN", package_slug: "no-inr" }));
  eq([r.json.amount, r.json.currency], ["8310.00", "INR"], "100 USD * 83.1");
  ok(String(store.orders[0].notes).includes("83.1"), "conversion recorded in notes");
  reset(); frankfurter = null;
  const r2 = await post(valid({ country: "IN", package_slug: "no-inr" }));
  eq([r2.status, r2.json.error], [503, "rate_unavailable"], "no rate -> refused");
  eq(store.orders.length, 0, "no order without a rate");
});

Deno.test("create (US): not configured -> 503 and no order", async () => {
  reset(); setPayPal(false);
  const r = await post(valid());
  eq([r.status, r.json.error], [503, "payments_not_configured"], "503");
  eq(store.orders.length, 0, "no order");
});

Deno.test("create (US): PayPal order uses server price and links order id", async () => {
  reset();
  const r = await post(valid({ amount: "0.01", price_usd: 0.01, currency: "INR" }));
  eq(r.status, 200, "status");
  eq([r.json.mode, r.json.paypal_order_id, r.json.amount, r.json.currency], ["paypal", "PPORDER12345", "149.00", "USD"], "response");
  const sent = JSON.parse(calls.find((c) => c.url.endsWith("/v2/checkout/orders"))!.body!);
  eq(sent.purchase_units[0].amount, { currency_code: "USD", value: "149.00" }, "PayPal amount from DB, not client");
  eq(sent.purchase_units[0].custom_id, r.json.order_id, "custom_id links the order");
  eq(sent.intent, "CAPTURE", "intent");
  const o = store.orders[0];
  eq([o.status, o.provider_order_id, o.payment_method, o.country_code], ["pending", "PPORDER12345", "paypal", "US"], "stored");
});

Deno.test("create (US): PayPal failure marks order failed, returns 502", async () => {
  reset();
  paypalCreate = () => Response.json({ message: "boom" }, { status: 500 });
  const r = await post(valid());
  eq([r.status, r.json.error], [502, "payment_provider_error"], "502");
  eq(store.orders[0].status, "failed", "order marked failed");
});

Deno.test("create: rate limit per email", async () => {
  reset();
  for (let i = 0; i < 5; i++) store.orders.push({ customer_email: "ada@example.com", created_at: new Date().toISOString() });
  const r = await post(valid());
  eq([r.status, r.json.error], [429, "too_many_requests"], "429");
});

function paypalOrderBody(orderId: string, over: Record<string, unknown> = {}, capOver: Record<string, unknown> = {}) {
  return {
    id: "PPORDER12345", status: "COMPLETED",
    purchase_units: [{ custom_id: orderId, payments: { captures: [{ id: "CAP1", status: "COMPLETED", amount: { currency_code: "USD", value: "149.00" }, ...capOver }] } }],
    ...over,
  };
}
async function pendingPayPalOrder() {
  reset();
  const r = await post(valid());
  return r.json.order_id as string;
}

Deno.test("capture: verified capture marks the order paid", async () => {
  const id = await pendingPayPalOrder();
  paypalCapture = () => Response.json(paypalOrderBody(id), { status: 201 });
  const r = await post({ action: "capture", paypal_order_id: "PPORDER12345" });
  eq([r.status, r.json.status], [200, "paid"], "paid");
  const o = store.orders[0];
  eq([o.status, o.provider_capture_id], ["paid", "CAP1"], "stored");
  ok(o.paid_at, "paid_at set");
});

Deno.test("capture: amount mismatch is never marked paid", async () => {
  const id = await pendingPayPalOrder();
  paypalCapture = () => Response.json(paypalOrderBody(id, {}, { amount: { currency_code: "USD", value: "1.00" } }), { status: 201 });
  const r = await post({ action: "capture", paypal_order_id: "PPORDER12345" });
  eq([r.status, r.json.status], [402, "failed"], "failed");
  eq(store.orders[0].status, "failed", "order failed");
});

Deno.test("capture: currency mismatch is never marked paid", async () => {
  const id = await pendingPayPalOrder();
  paypalCapture = () => Response.json(paypalOrderBody(id, {}, { amount: { currency_code: "EUR", value: "149.00" } }), { status: 201 });
  eq((await post({ action: "capture", paypal_order_id: "PPORDER12345" })).json.status, "failed", "failed");
});

Deno.test("capture: PayPal order for a different local order is never marked paid", async () => {
  await pendingPayPalOrder();
  paypalCapture = () => Response.json(paypalOrderBody("00000000-0000-0000-0000-000000000000"), { status: 201 });
  eq((await post({ action: "capture", paypal_order_id: "PPORDER12345" })).json.status, "failed", "custom_id mismatch");
  eq(store.orders[0].status, "failed", "not paid");
});

Deno.test("capture: PENDING capture stays pending", async () => {
  const id = await pendingPayPalOrder();
  paypalCapture = () => Response.json(paypalOrderBody(id, { status: "COMPLETED" }, { status: "PENDING" }), { status: 201 });
  const r = await post({ action: "capture", paypal_order_id: "PPORDER12345" });
  eq(r.json.status, "pending", "pending");
  eq(store.orders[0].status, "pending", "order still pending");
});

Deno.test("capture: declined capture is not paid", async () => {
  const id = await pendingPayPalOrder();
  paypalCapture = () => Response.json(paypalOrderBody(id, { status: "COMPLETED" }, { status: "DECLINED" }), { status: 201 });
  eq((await post({ action: "capture", paypal_order_id: "PPORDER12345" })).json.status, "failed", "failed");
});

Deno.test("capture: retry after PayPal says already captured verifies via GET order", async () => {
  const id = await pendingPayPalOrder();
  paypalCapture = () => Response.json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "ORDER_ALREADY_CAPTURED" }] }, { status: 422 });
  paypalGetOrder = () => Response.json(paypalOrderBody(id));
  eq((await post({ action: "capture", paypal_order_id: "PPORDER12345" })).json.status, "paid", "paid after verification");
});

Deno.test("capture: PayPal outage leaves order pending, returns error", async () => {
  await pendingPayPalOrder();
  paypalCapture = () => Response.json({}, { status: 500 });
  paypalGetOrder = () => Response.json({}, { status: 500 });
  const r = await post({ action: "capture", paypal_order_id: "PPORDER12345" });
  eq([r.status, r.json.status], [502, "error"], "502");
  eq(store.orders[0].status, "pending", "still pending");
});

Deno.test("capture: already paid is idempotent and does not call PayPal again", async () => {
  await pendingPayPalOrder();
  store.orders[0].status = "paid";
  calls = [];
  const r = await post({ action: "capture", paypal_order_id: "PPORDER12345" });
  eq(r.json.status, "paid", "paid");
  eq(calls.length, 0, "no PayPal call");
});

Deno.test("capture: unknown or malformed order ids", async () => {
  reset();
  eq((await post({ action: "capture", paypal_order_id: "UNKNOWN12345" })).status, 404, "unknown");
  eq((await post({ action: "capture", paypal_order_id: "x'; drop" })).status, 400, "malformed");
});

Deno.test("capture: an India manual order cannot be 'captured'", async () => {
  reset();
  const r = await post(valid({ country: "IN" }));
  store.orders[0].provider_order_id = "PPORDER12345";
  calls = [];
  eq((await post({ action: "capture", paypal_order_id: "PPORDER12345" })).status, 404, "manual orders are not capturable");
  eq(calls.length, 0, "PayPal not called");
  ok(r.json.mode === "manual", "was manual");
});

Deno.test("http: CORS, methods and bad input", async () => {
  reset();
  const bad = await get("https://evil.example");
  eq(bad.status, 403, "unknown origin refused");
  const good = await get();
  eq(good.headers.get("access-control-allow-origin"), ORIGIN, "allowed origin echoed");
  const pre = await handler(new Request("http://fn/", { method: "OPTIONS", headers: { origin: ORIGIN } }));
  eq(pre.status, 204, "preflight");
  const del = await handler(new Request("http://fn/", { method: "DELETE" }));
  eq(del.status, 405, "method");
  eq((await post({ action: "nope" })).status, 400, "unknown action");
  const junk = await handler(new Request("http://fn/", { method: "POST", body: "{not json" }));
  eq(junk.status, 400, "invalid json");
  const big = await handler(new Request("http://fn/", { method: "POST", headers: { "content-length": "99999" }, body: "{}" }));
  eq(big.status, 413, "too large");
});
