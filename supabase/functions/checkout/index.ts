// Suraj Web: checkout edge function.
//
//   GET   -> public config + the current USD->INR rate (cached, from frankfurter.dev)
//   POST  {action:"create"}  -> creates an order. Price always comes from the database.
//   POST  {action:"capture"} -> captures a PayPal order and marks it paid ONLY after
//                               PayPal confirms the capture and amount/currency match.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET   PayPal REST app credentials
//   PAYPAL_ENV                               "sandbox" (default) or "live"
//   ALLOWED_ORIGINS                          optional, comma separated
//   BLOCKED_COUNTRIES                        optional, comma separated ISO codes
//
// Nothing here simulates a payment: if PayPal is not configured, create returns 503.

import { createClient } from "npm:@supabase/supabase-js@2";

const DEFAULT_ORIGINS = [
  "https://surajathya63-droid.github.io",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
];
// Conservative default: embargoed or PayPal-unavailable countries. Check PayPal's
// current list and override with the BLOCKED_COUNTRIES secret if needed.
const DEFAULT_BLOCKED = ["CU", "IR", "KP", "SY", "RU"];
const RATE_TTL_MS = 6 * 60 * 60 * 1000; // refresh when older than 6 hours
const RATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // never show a rate older than 7 days

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

// ───────────── helpers ─────────────

function allowedOrigins(): string[] {
  const v = Deno.env.get("ALLOWED_ORIGINS");
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
}

function blockedCountries(): string[] {
  const v = Deno.env.get("BLOCKED_COUNTRIES");
  return (v ? v.split(",") : DEFAULT_BLOCKED).map((s) => s.trim().toUpperCase()).filter(Boolean);
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const h: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
    "Access-Control-Max-Age": "86400",
  };
  if (allowedOrigins().includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

function reply(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

const money = (n: number) => n.toFixed(2);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ───────────── exchange rate (real data only) ─────────────

async function fetchFrankfurterUsdInr(): Promise<{ rate: number; date: string } | null> {
  const urls = [
    "https://api.frankfurter.dev/v2/rate/USD/INR",
    "https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR",
  ];
  for (const url of urls) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } });
      if (!r.ok) continue;
      // deno-lint-ignore no-explicit-any
      const j: any = await r.json();
      let rate: unknown;
      let date: unknown;
      if (Array.isArray(j)) { rate = j[0]?.rate; date = j[0]?.date; }
      else if (typeof j?.rate === "number") { rate = j.rate; date = j.date; }
      else if (typeof j?.rates?.INR === "number") { rate = j.rates.INR; date = j.date; }
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0 &&
          typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return { rate, date };
      }
    } catch (e) {
      console.error("rate fetch failed", e instanceof Error ? e.message : String(e));
    }
  }
  return null;
}

type RateInfo = { rate: number; rate_date: string; source: string; stale: boolean };

async function getUsdInr(): Promise<RateInfo | null> {
  const { data: prev } = await db.from("exchange_rates")
    .select("rate, rate_date, source, fetched_at")
    .eq("base_currency", "USD").eq("quote_currency", "INR").maybeSingle();

  const age = prev ? Date.now() - new Date(prev.fetched_at).getTime() : Infinity;
  if (prev && age < RATE_TTL_MS) {
    return { rate: Number(prev.rate), rate_date: prev.rate_date, source: prev.source, stale: false };
  }

  const fresh = await fetchFrankfurterUsdInr();
  if (fresh) {
    const old = prev ? Number(prev.rate) : null;
    const sane = old ? Math.abs(fresh.rate / old - 1) <= 0.15 : fresh.rate > 10 && fresh.rate < 500;
    if (sane) {
      const row = {
        base_currency: "USD", quote_currency: "INR", rate: fresh.rate,
        rate_date: fresh.date, source: "frankfurter.dev", fetched_at: new Date().toISOString(),
      };
      const { error } = await db.from("exchange_rates").upsert(row);
      if (error) console.error("rate upsert failed", error.message);
      return { rate: fresh.rate, rate_date: fresh.date, source: "frankfurter.dev", stale: false };
    }
    console.error("rate rejected by sanity check", fresh.rate, old);
  }

  if (prev && age < RATE_MAX_AGE_MS) {
    return { rate: Number(prev.rate), rate_date: prev.rate_date, source: prev.source, stale: true };
  }
  return null; // no trustworthy rate: callers must say so, never invent one
}

// ───────────── PayPal ─────────────

function paypalConfig() {
  const id = Deno.env.get("PAYPAL_CLIENT_ID");
  const secret = Deno.env.get("PAYPAL_CLIENT_SECRET");
  if (!id || !secret) return null;
  const env = (Deno.env.get("PAYPAL_ENV") ?? "sandbox").toLowerCase() === "live" ? "live" : "sandbox";
  const base = env === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
  return { id, secret, env, base };
}

async function paypalToken(pp: NonNullable<ReturnType<typeof paypalConfig>>): Promise<string> {
  const r = await fetch(`${pp.base}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + btoa(`${pp.id}:${pp.secret}`),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`paypal token ${r.status}`);
  const j = await r.json();
  if (!j.access_token) throw new Error("paypal token missing");
  return j.access_token as string;
}

// ───────────── handlers ─────────────

async function handleConfig(req: Request): Promise<Response> {
  const pp = paypalConfig();
  const rate = await getUsdInr();
  return reply(req, {
    paypal_enabled: !!pp,
    paypal_client_id: pp?.id ?? null,
    paypal_env: pp?.env ?? null,
    blocked_countries: blockedCountries(),
    rate: rate
      ? { base: "USD", quote: "INR", value: rate.rate, date: rate.rate_date, source: rate.source, stale: rate.stale }
      : null,
  });
}

// deno-lint-ignore no-explicit-any
async function handleCreate(req: Request, body: any): Promise<Response> {
  const slug = String(body.package_slug ?? "");
  const name = String(body.name ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const country = String(body.country ?? "").trim().toUpperCase();

  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 60) return reply(req, { error: "invalid_package" }, 400);
  if (name.length < 1 || name.length > 100) return reply(req, { error: "invalid_name" }, 400);
  if (email.length > 254 || !EMAIL_RE.test(email)) return reply(req, { error: "invalid_email" }, 400);
  if (!/^[A-Z]{2}$/.test(country)) return reply(req, { error: "invalid_country" }, 400);
  if (body.accepted_terms !== true) return reply(req, { error: "terms_required" }, 400);
  if (body.website) return reply(req, { ok: true }, 200); // honeypot: bots fill this; pretend success, create nothing
  if (blockedCountries().includes(country)) return reply(req, { error: "country_not_supported" }, 403);

  // Basic abuse limits
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const minuteAgo = new Date(Date.now() - 60_000).toISOString();
  const [{ count: byEmail }, { count: lastMinute }] = await Promise.all([
    db.from("orders").select("id", { count: "exact", head: true }).eq("customer_email", email).gte("created_at", hourAgo),
    db.from("orders").select("id", { count: "exact", head: true }).gte("created_at", minuteAgo),
  ]);
  if ((byEmail ?? 0) >= 5 || (lastMinute ?? 0) >= 30) return reply(req, { error: "too_many_requests" }, 429);

  const { data: pkg } = await db.from("packages")
    .select("id, slug, name, price_usd, price_inr")
    .eq("slug", slug).eq("is_active", true).maybeSingle();
  if (!pkg) return reply(req, { error: "package_not_found" }, 404);

  const orderId = crypto.randomUUID();
  const base = {
    id: orderId, package_id: pkg.id, package_slug: pkg.slug, package_name: pkg.name,
    customer_name: name, customer_email: email, country_code: country,
  };

  // ── India: PayPal India is cross-border only, so no online payment here.
  if (country === "IN") {
    let amount: number;
    let note = "Accepted terms and privacy policy at checkout. Payment to be arranged by UPI/bank transfer.";
    if (pkg.price_inr != null) {
      amount = Number(pkg.price_inr);
    } else {
      const rate = await getUsdInr();
      if (!rate) return reply(req, { error: "rate_unavailable" }, 503);
      amount = Math.round(Number(pkg.price_usd) * rate.rate);
      note += ` INR amount converted from USD at 1 USD = ${rate.rate} INR (${rate.rate_date}, ${rate.source}).`;
    }
    const { error } = await db.from("orders").insert({
      ...base, currency: "INR", amount: money(amount), payment_method: "manual", status: "pending", notes: note,
    });
    if (error) { console.error("order insert failed", error.message); return reply(req, { error: "server_error" }, 500); }
    return reply(req, {
      mode: "manual", order_id: orderId, reference: orderId.slice(0, 8).toUpperCase(),
      amount: money(amount), currency: "INR", package_name: pkg.name,
    });
  }

  // ── Everywhere else: PayPal, USD.
  const pp = paypalConfig();
  if (!pp) return reply(req, { error: "payments_not_configured" }, 503);

  const amount = Number(pkg.price_usd);
  const { error: insErr } = await db.from("orders").insert({
    ...base, currency: "USD", amount: money(amount), payment_method: "paypal", status: "pending",
    notes: "Accepted terms and privacy policy at checkout.",
  });
  if (insErr) { console.error("order insert failed", insErr.message); return reply(req, { error: "server_error" }, 500); }

  try {
    const token = await paypalToken(pp);
    const r = await fetch(`${pp.base}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/json", "PayPal-Request-Id": orderId,
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: pkg.slug, custom_id: orderId, invoice_id: orderId,
          description: `${pkg.name} (Suraj Web)`.slice(0, 127),
          amount: { currency_code: "USD", value: money(amount) },
        }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json();
    if (!r.ok || !j.id) throw new Error(`paypal create ${r.status}`);
    await db.from("orders").update({ provider_order_id: j.id }).eq("id", orderId);
    return reply(req, {
      mode: "paypal", order_id: orderId, paypal_order_id: j.id,
      amount: money(amount), currency: "USD", package_name: pkg.name,
    });
  } catch (e) {
    console.error("paypal create failed", e instanceof Error ? e.message : String(e));
    await db.from("orders").update({ status: "failed", notes: "PayPal order creation failed." }).eq("id", orderId);
    return reply(req, { error: "payment_provider_error" }, 502);
  }
}

// deno-lint-ignore no-explicit-any
function verifyCapture(data: any, order: { id: string; amount: string | number; currency: string }) {
  const unit = data?.purchase_units?.[0];
  const cap = unit?.payments?.captures?.[0];
  if (!cap) return { ok: false as const, state: "failed" as const };
  const matches = unit.custom_id === order.id &&
    cap.amount?.currency_code === order.currency &&
    Number(cap.amount?.value).toFixed(2) === Number(order.amount).toFixed(2);
  if (!matches) return { ok: false as const, state: "failed" as const };
  if (data.status === "COMPLETED" && cap.status === "COMPLETED") return { ok: true as const, captureId: cap.id as string };
  if (cap.status === "PENDING") return { ok: false as const, state: "pending" as const };
  return { ok: false as const, state: "failed" as const };
}

// deno-lint-ignore no-explicit-any
async function handleCapture(req: Request, body: any): Promise<Response> {
  const ppOrderId = String(body.paypal_order_id ?? "");
  if (!/^[A-Za-z0-9_-]{5,64}$/.test(ppOrderId)) return reply(req, { error: "invalid_order" }, 400);

  const { data: order } = await db.from("orders")
    .select("id, status, amount, currency, package_name")
    .eq("provider_order_id", ppOrderId).eq("payment_method", "paypal").maybeSingle();
  if (!order) return reply(req, { error: "order_not_found" }, 404);
  if (order.status === "paid") return reply(req, { status: "paid", order_id: order.id, package_name: order.package_name });

  const pp = paypalConfig();
  if (!pp) return reply(req, { error: "payments_not_configured" }, 503);

  try {
    const token = await paypalToken(pp);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    let r = await fetch(`${pp.base}/v2/checkout/orders/${ppOrderId}/capture`, {
      method: "POST", headers: { ...headers, "PayPal-Request-Id": `capture-${order.id}` }, body: "{}",
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      // e.g. already captured on a retry: read the order and verify it instead.
      r = await fetch(`${pp.base}/v2/checkout/orders/${ppOrderId}`, { headers, signal: AbortSignal.timeout(15000) });
      if (!r.ok) return reply(req, { status: "error", error: "payment_provider_error" }, 502);
    }
    const data = await r.json();
    const v = verifyCapture(data, order);
    if (v.ok) {
      await db.from("orders").update({
        status: "paid", provider_capture_id: v.captureId, paid_at: new Date().toISOString(),
      }).eq("id", order.id);
      return reply(req, { status: "paid", order_id: order.id, package_name: order.package_name });
    }
    if (v.state === "pending") return reply(req, { status: "pending", order_id: order.id });
    await db.from("orders").update({ status: "failed", notes: "PayPal capture did not verify." }).eq("id", order.id);
    return reply(req, { status: "failed", order_id: order.id }, 402);
  } catch (e) {
    console.error("capture failed", e instanceof Error ? e.message : String(e));
    return reply(req, { status: "error", error: "payment_provider_error" }, 502);
  }
}

// ───────────── entry ─────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });

  const origin = req.headers.get("origin");
  if (origin && !allowedOrigins().includes(origin)) return reply(req, { error: "origin_not_allowed" }, 403);

  try {
    if (req.method === "GET") return await handleConfig(req);
    if (req.method !== "POST") return reply(req, { error: "method_not_allowed" }, 405);

    if (Number(req.headers.get("content-length") ?? 0) > 5000) return reply(req, { error: "too_large" }, 413);
    // deno-lint-ignore no-explicit-any
    let body: any;
    try { body = await req.json(); } catch { return reply(req, { error: "invalid_json" }, 400); }

    if (body?.action === "create") return await handleCreate(req, body);
    if (body?.action === "capture") return await handleCapture(req, body);
    return reply(req, { error: "unknown_action" }, 400);
  } catch (e) {
    console.error("checkout error", e instanceof Error ? e.message : String(e));
    return reply(req, { error: "server_error" }, 500);
  }
});
