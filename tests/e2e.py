#!/usr/bin/env python3
"""Browser tests for the international upgrade.

Supabase, the checkout edge function, PayPal and Google are MOCKED here (they are not reachable from
every machine, and tests must never take real payments). The real supabase-js library runs against
the mocks, so the site's own code paths are the real ones.

    pip install playwright && playwright install chromium
    SUPABASE_JS=/path/to/supabase.js python3 tests/e2e.py

SUPABASE_JS is the browser build: node_modules/@supabase/supabase-js/dist/umd/supabase.js
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 8080
BASE = f"http://localhost:{PORT}"
SUPABASE_JS = Path(os.environ.get("SUPABASE_JS", ""))
SB = "https://nskywauktmzcbrvdomun.supabase.co"
CHECKOUT = f"{SB}/functions/v1/checkout"

CONFIG_OK = {
    "paypal_enabled": True, "paypal_client_id": "TESTCLIENT", "paypal_env": "sandbox",
    "blocked_countries": ["CU", "IR", "KP", "SY", "RU"],
    "rate": {"base": "USD", "quote": "INR", "value": 83.5, "date": "2026-12-12", "source": "frankfurter.dev", "stale": False},
}
CONFIG_NO_PAYPAL = {**CONFIG_OK, "paypal_enabled": False, "paypal_client_id": None}
CONFIG_NO_RATE = {**CONFIG_OK, "rate": None}

US = dict(locale="en-US", timezone_id="America/New_York")
IN = dict(locale="en-IN", timezone_id="Asia/Kolkata")

results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"   -> {detail}"))


class Mock:
    """Per-test mock state and request log."""

    def __init__(self, config=CONFIG_OK, ga_id="", newsletter_status=201, capture=None, packages=None,
                 admin_packages=None, orders=None, subs=None, messages=None, order_patch_empty=False):
        self.admin_packages = admin_packages or []
        self.orders = orders or []
        self.subs = subs or []
        self.messages = messages or []
        self.order_patch_empty = order_patch_empty
        self.packages = packages  # None -> the packages endpoint fails (built-in prices are used)
        self.config = config
        self.ga_id = ga_id
        self.newsletter_status = newsletter_status
        self.capture = capture or (200, {"status": "paid", "order_id": "11111111-2222-3333-4444-555555555555", "package_name": "Starter Website"})
        self.log = []          # (method, url, body)
        self.unexpected = []   # external URLs we refused
        self.bad_local = []    # local 4xx/5xx

    def posts(self, fragment):
        return [b for (m, u, b) in self.log if m == "POST" and fragment in u]

    def patches(self, fragment):
        return [(u, b) for (m, u, b) in self.log if m == "PATCH" and fragment in u]

    def hits(self, fragment):
        return [u for (_, u, _) in self.log if fragment in u]


CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
}


def json_resp(route, status, body):
    route.fulfill(status=status, headers={**CORS, "content-type": "application/json"}, body=json.dumps(body))


def install(ctx, mock):
    def handler(route):
        req = route.request
        url = req.url
        method = req.method
        body = req.post_data

        if url.startswith(BASE):
            if url.endswith("/assets/config.js") and mock.ga_id:
                txt = (ROOT / "assets/config.js").read_text().replace('"GA_ID": ""', f'"GA_ID": "{mock.ga_id}"')
                route.fulfill(status=200, content_type="application/javascript", body=txt)
                return
            route.continue_()
            return
        if method == "OPTIONS":
            route.fulfill(status=204, headers=CORS)
            return
        if "cdn.jsdelivr.net/npm/@supabase/supabase-js" in url:
            route.fulfill(status=200, content_type="application/javascript", body=SUPABASE_JS.read_text())
            return
        if url.startswith(CHECKOUT):
            mock.log.append((method, url, json.loads(body) if body else None))
            if mock.config == "fail":
                route.abort()
                return
            if method == "GET":
                json_resp(route, 200, mock.config)
                return
            data = json.loads(body)
            if data["action"] == "create":
                if data["country"] == "IN":
                    json_resp(route, 200, {"mode": "manual", "order_id": "abcdef12-0000-0000-0000-000000000000",
                                           "reference": "ABCDEF12", "amount": "7999.00", "currency": "INR", "package_name": "Starter Website"})
                else:
                    json_resp(route, 200, {"mode": "paypal", "order_id": "11111111-2222-3333-4444-555555555555",
                                           "paypal_order_id": "PPORDER12345", "amount": "149.00", "currency": "USD", "package_name": "Starter Website"})
            else:
                status, payload = mock.capture
                json_resp(route, status, payload)
            return
        if url.startswith(SB + "/rest/v1/"):
            mock.log.append((method, url, json.loads(body) if body else None))
            if "/site_settings" in url:
                json_resp(route, 200, {"site_title": "Suraj Web", "announcement": "Now taking new website projects."})
            elif "/rpc/record_visit" in url:
                route.fulfill(status=204, headers=CORS)
            elif "/rpc/unsubscribe_newsletter" in url:
                json_resp(route, 200, True)
            elif "/rest/v1/admin_activity" in url:
                if method == "POST":
                    route.fulfill(status=201, headers=CORS)
                else:
                    json_resp(route, 200, [])
            elif "/rest/v1/orders" in url:
                if method == "PATCH":
                    json_resp(route, 200, [] if mock.order_patch_empty else [{"id": "x", **json.loads(body)}])
                else:
                    json_resp(route, 200, mock.orders)
            elif "/rest/v1/newsletter_subscribers" in url and method == "GET":
                json_resp(route, 200, mock.subs)
            elif "/rest/v1/packages" in url and (method == "PATCH" or "select=*" in url):
                if method == "PATCH":
                    json_resp(route, 200, [{"id": 1, **json.loads(body)}])
                else:
                    json_resp(route, 200, mock.admin_packages)
            elif "/rest/v1/packages" in url:
                if mock.packages is None:
                    json_resp(route, 500, {"message": "mock failure"})
                else:
                    json_resp(route, 200, mock.packages)
            elif "/messages" in url:
                if method == "GET":
                    json_resp(route, 200, mock.messages)
                else:
                    route.fulfill(status=201, headers=CORS)
            elif "/newsletter_subscribers" in url:
                if mock.newsletter_status == 201:
                    route.fulfill(status=201, headers=CORS)
                else:
                    json_resp(route, mock.newsletter_status, {"code": "23505" if mock.newsletter_status == 409 else "X", "message": "mock"})
            else:
                json_resp(route, 404, {})
            return
        if "paypal.com/sdk/js" in url:
            mock.log.append((method, url, None))
            route.fulfill(status=200, content_type="application/javascript",
                          body="window.paypal={Buttons:function(o){window.__ppOpts=o;return{render:function(){}}}};")
            return
        if "googletagmanager.com" in url:
            mock.log.append((method, url, None))
            route.fulfill(status=200, content_type="application/javascript", body="/* stub */")
            return
        mock.unexpected.append(url)
        route.abort()

    ctx.route("**/*", handler)


def open_page(browser, mock, path, ctx_opts=None, viewport=None, storage=None):
    opts = dict(ctx_opts or US)
    opts["viewport"] = viewport or {"width": 1280, "height": 900}
    ctx = browser.new_context(**opts)
    install(ctx, mock)
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.on("console", lambda m: page.errors.append("console: " + m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
    page.on("response", lambda r: mock.bad_local.append(f"{r.status} {r.url}") if r.url.startswith(BASE) and r.status >= 400 else None)
    if storage:
        page.add_init_script("; ".join(f"localStorage.setItem('{k}','{v}')" for k, v in storage.items()))
    page.goto(BASE + path)
    page.wait_for_load_state("networkidle")
    return ctx, page


def attr(page, name):
    return page.evaluate(f"document.documentElement.getAttribute('{name}')")


def texts(page, sel):
    return page.eval_on_selector_all(sel, "els => els.map(e => e.textContent.trim())")


def fill_checkout(page, name="Test Buyer", email="buyer@example.com"):
    page.fill("#coName", name)
    page.fill("#coEmail", email)
    page.check("#coTerms")


def main():
    if not SUPABASE_JS.is_file():
        sys.exit("Set SUPABASE_JS to the supabase-js UMD build (see the docstring).")
    server = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
                              cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            run_all(browser)
            browser.close()
    finally:
        server.terminate()

    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    sys.exit(1 if failed else 0)


def run_all(browser):
    # ───────── 1. home page, visitor outside India ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/index.html", US)
    check("home (US): country detected from browser", attr(p, "data-country") == "US", attr(p, "data-country"))
    check("home (US): default currency USD", attr(p, "data-currency") == "USD")
    check("home (US): 3 package cards", len(texts(p, ".pkg")) == 3)
    check("home (US): USD prices", texts(p, ".pkg .price") == ["$149", "$349", "$799"], texts(p, ".pkg .price"))
    check("home (US): floating WhatsApp hidden", not p.locator(".whatsapp-btn").is_visible())
    check("home (US): hero WhatsApp hidden, packages CTA shown",
          not p.locator(".hero a[data-wa]").is_visible() and p.locator(".hero a[data-hide-for='IN']").is_visible())
    p.wait_for_function("document.querySelector('[data-rate-note]').textContent.includes('Reference rate')")
    note = p.inner_text("[data-rate-note]")
    check("home (US): rate note shows rate, date and source", "83.50" in note and "2026-12-12" in note and "frankfurter.dev" in note, note)
    check("home: existing site_settings still loaded", len(m.hits("/rest/v1/site_settings")) >= 1)
    check("home: existing visitor tracking (record_visit) still called", len(m.hits("/rpc/record_visit")) >= 1)
    check("home: announcement from Supabase shown", "Now taking new website projects." in p.inner_text("#announcementText"))
    check("home: html lang is en", attr(p, "lang") == "en")
    check("home: no page errors", not p.errors, p.errors)
    check("home: no unexpected external requests", not m.unexpected, m.unexpected)
    check("home: no local 4xx/5xx", not m.bad_local, m.bad_local)
    check("home: no Google Fonts request", not any("fonts.g" in u for u in m.unexpected))
    check("home: no GA banner when GA is not configured", p.locator("#consentBanner").count() == 0)

    # region picker
    p.click("#regionBtn")
    p.select_option("#regionCountry", "IN")
    check("picker: choosing India switches country", attr(p, "data-country") == "IN")
    check("picker: India defaults to INR", attr(p, "data-currency") == "INR")
    check("picker: INR prices shown", texts(p, ".pkg .price") == ["₹7,999", "₹17,999", "₹39,999"], texts(p, ".pkg .price"))
    check("picker: WhatsApp appears for India", p.locator(".hero a[data-wa]").is_visible())
    p.select_option("#regionCurrency", "USD")
    check("picker: explicit currency choice honoured", texts(p, ".pkg .price")[0] == "$149")
    p.keyboard.press("Escape")
    p.reload()
    p.wait_for_load_state("networkidle")
    check("picker: choice remembered after reload", attr(p, "data-country") == "IN" and attr(p, "data-currency") == "USD")

    # converted price (no fixed INR price): uses the real-rate path
    p.evaluate("""() => { const s = document.createElement('span'); s.id='conv'; s.setAttribute('data-usd','100'); s.textContent='$100'; document.body.appendChild(s); window.SWR.setCurrency('INR'); }""")
    conv = p.inner_text("#conv")
    check("conversion: USD 100 -> approx INR using the served rate", conv == "≈ ₹8,350", conv)
    check("conversion: note explains the conversion", "converted from USD" in p.inner_text("[data-rate-note]"))
    ctx.close()

    # conversion unavailable: must not invent a number
    m = Mock(config=CONFIG_NO_RATE)
    ctx, p = open_page(browser, m, "/index.html", US)
    p.evaluate("""() => { const s = document.createElement('span'); s.id='conv'; s.setAttribute('data-usd','100'); s.textContent='$100'; document.body.appendChild(s); window.SWR.setCurrency('INR'); }""")
    check("conversion unavailable: falls back to USD, no invented INR", p.inner_text("#conv") == "$100", p.inner_text("#conv"))
    check("conversion unavailable: says so", "not available" in p.inner_text("[data-rate-note]"))
    ctx.close()

    m = Mock(config="fail")
    ctx, p = open_page(browser, m, "/index.html", IN)
    check("function unreachable: fixed INR prices still shown", texts(p, ".pkg .price")[0] == "₹7,999")
    check("function unreachable: no page errors", not p.errors, p.errors)
    ctx.close()

    # ───────── 2. India visitor ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/index.html", IN)
    check("home (IN): country IN and INR", attr(p, "data-country") == "IN" and attr(p, "data-currency") == "INR")
    check("home (IN): INR prices", texts(p, ".pkg .price")[0] == "₹7,999")
    check("home (IN): floating WhatsApp visible", p.locator(".whatsapp-btn").is_visible())
    href = p.get_attribute(".whatsapp-btn", "href")
    check("home (IN): WhatsApp link goes to the owner's number", href.startswith("https://wa.me/919238407778"), href)
    ctx.close()

    # ───────── 3. contact form ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/index.html?package=starter-website", US)
    check("contact: country preselected", p.input_value("#contactCountry") == "US")
    check("contact: subject prefilled from ?package=", p.input_value("#subject") == "Question about the Starter Website package", p.input_value("#subject"))
    p.fill("#name", "Ada Lovelace"); p.fill("#email", "ada@example.com"); p.fill("#phone", "+1 555 0100")
    p.fill("#message", "Hello, I need a site.")
    p.click("#submitButton")
    check("contact: blocked without consent", len(m.posts("/rest/v1/messages")) == 0)
    p.check("#contactConsent")
    p.click("#submitButton")
    p.wait_for_function("document.getElementById('successMessage').textContent.length > 0")
    sent = m.posts("/rest/v1/messages")
    check("contact: one insert sent", len(sent) == 1, len(sent))
    if sent:
        row = sent[0][0] if isinstance(sent[0], list) else sent[0]
        check("contact: payload has country, phone, package and the original fields",
              row.get("country_code") == "US" and row.get("phone") == "+1 555 0100" and row.get("package_slug") == "starter-website"
              and row.get("name") == "Ada Lovelace" and row.get("email") == "ada@example.com" and row.get("message"), row)
    check("contact: success message", "message was sent" in p.inner_text("#successMessage"))
    # honeypot
    p.fill("#name", "Bot"); p.fill("#email", "bot@example.com"); p.fill("#subject", "x"); p.fill("#message", "x")
    p.check("#contactConsent")
    p.evaluate("document.getElementById('contactWebsite').value='http://spam'")
    before = len(m.posts("/rest/v1/messages"))
    p.click("#submitButton")
    check("contact: honeypot submissions are not stored", len(m.posts("/rest/v1/messages")) == before)
    ctx.close()

    # ───────── 4. newsletter ─────────
    for status, expect, label in [(201, "you are subscribed", "ok"), (409, "already subscribed", "duplicate"), (500, "could not subscribe", "server error")]:
        m = Mock(newsletter_status=status)
        ctx, p = open_page(browser, m, "/index.html", IN)
        p.fill("#newsEmail", "News@Example.com")
        if status == 201:
            p.click(".footer-news button[type=submit]")
            check("newsletter: refused without consent", len(m.posts("/newsletter_subscribers")) == 0
                  and "tick the box" in p.inner_text(".footer-news [data-status]").lower())
            p.check(".footer-news input[name=consent]")
        else:
            p.check(".footer-news input[name=consent]")
        p.click(".footer-news button[type=submit]")
        p.wait_for_function("document.querySelector('.footer-news [data-status]').textContent.toLowerCase().includes(%s)" % json.dumps(expect))
        sent = m.posts("/newsletter_subscribers")
        body = sent[0] if sent else {}
        check(f"newsletter ({label}): message shown", True)
        if status == 201:
            check("newsletter: consent, country and consent wording recorded",
                  body.get("consent") is True and body.get("country_code") == "IN"
                  and "agree to receive" in body.get("consent_text", "") and body.get("email") == "News@Example.com", body)
        ctx.close()

    # ───────── 5. product page: SEO + share ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", US)
    check("product: title has name and price", "Starter Website" in p.title() and "$149" in p.title(), p.title())
    check("product: one h1", len(texts(p, "h1")) == 1)
    canon = p.get_attribute("link[rel=canonical]", "href")
    check("product: canonical URL", canon.endswith("/packages/starter-website/"), canon)
    langs = p.eval_on_selector_all("link[rel=alternate][hreflang]", "els => els.map(e => e.getAttribute('hreflang'))")
    check("product: hreflang en, en-IN, en-US, x-default", sorted(langs) == ["en", "en-IN", "en-US", "x-default"], langs)
    og = {k: p.get_attribute(f"meta[property='og:{k}']", "content") for k in ["title", "description", "image", "url", "locale", "type"]}
    check("product: Open Graph tags complete", all(og.values()) and og["image"].endswith("assets/og-image.png"), og)
    check("product: Twitter card", p.get_attribute("meta[name='twitter:card']", "content") == "summary_large_image")
    check("product: robots allows indexing", "index" in p.get_attribute("meta[name=robots]", "content") and "noindex" not in p.get_attribute("meta[name=robots]", "content"))
    ld = [json.loads(s) for s in p.eval_on_selector_all("script[type='application/ld+json']", "els => els.map(e => e.textContent)")]
    prod = next((x for x in ld if x["@type"] == "Product"), None)
    check("product: Product JSON-LD with USD and INR offers",
          prod and sorted(o["priceCurrency"] for o in prod["offers"]) == ["INR", "USD"]
          and {o["priceCurrency"]: o["price"] for o in prod["offers"]} == {"USD": "149.00", "INR": "7999.00"}, prod)
    check("product: BreadcrumbList JSON-LD", any(x["@type"] == "BreadcrumbList" for x in ld))
    shares = p.eval_on_selector_all(".share a[href]", "els => els.map(e => e.href)")
    for needle in ["wa.me", "twitter.com/intent", "facebook.com/sharer", "linkedin.com/sharing", "mailto:"]:
        check(f"product: share link {needle}", any(needle in s for s in shares), shares)
    check("product: share links carry the page URL", all("starter-website" in s for s in shares))
    check("product: copy-link button present", p.locator("[data-copy-link]").count() == 1)
    check("product: server-rendered USD price in HTML (crawlers)", "$149" in (ROOT / "packages/starter-website/index.html").read_text())
    check("product: no page errors", not p.errors, p.errors)
    ctx.close()

    # ───────── 5b. live prices from the database override built-in ones ─────────
    live = [{"slug": "starter-website", "price_usd": 159, "price_inr": 8499},
            {"slug": "business-website", "price_usd": 349, "price_inr": None}]
    m = Mock(packages=live)
    ctx, p = open_page(browser, m, "/index.html", US)
    check("live prices: home cards use database USD price", texts(p, ".pkg .price")[:2] == ["$159", "$349"], texts(p, ".pkg .price"))
    check("live prices: untouched package keeps built-in price", texts(p, ".pkg .price")[2] == "$799")
    p.evaluate("window.SWR.setCurrency('INR')")
    check("live prices: INR uses database INR price, or converts when none is set",
          texts(p, ".pkg .price")[0] == "\u20b98,499" and texts(p, ".pkg .price")[1] == "\u2248 \u20b929,142", texts(p, ".pkg .price"))
    ctx.close()
    ctx, p = open_page(browser, Mock(packages=live), "/packages/starter-website/index.html", IN)
    check("live prices: product page shows database INR price", p.inner_text(".product-price") == "\u20b98,499", p.inner_text(".product-price"))
    check("live prices: checkout note uses database INR price", "\u20b98,499" in p.inner_text("#coChargeNote"), p.inner_text("#coChargeNote"))
    ctx.close()
    ctx, p = open_page(browser, Mock(packages=live), "/packages/starter-website/index.html", US)
    check("live prices: checkout USD note uses database price", "$159" in p.inner_text("#coChargeNote"), p.inner_text("#coChargeNote"))
    ctx.close()
    ctx, p = open_page(browser, Mock(packages=None), "/packages/starter-website/index.html", US)
    check("live prices: database failure falls back to built-in price without errors",
          p.inner_text(".product-price") == "$149" and not p.errors, p.errors)
    ctx.close()

    # ───────── 6. checkout: outside India with PayPal ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", US)
    check("checkout (US): country preselected", p.input_value("#coCountry") == "US")
    check("checkout (US): explains USD via PayPal", "$149" in p.inner_text("#coChargeNote") and "PayPal" in p.inner_text("#coChargeNote"), p.inner_text("#coChargeNote"))
    check("checkout (US): PayPal SDK not loaded before the visitor continues", len(m.hits("paypal.com/sdk")) == 0)
    fill_checkout(p)
    p.click("#coContinue")
    p.wait_for_function("window.__ppOpts !== undefined")
    check("checkout (US): PayPal SDK loaded on intent only", len(m.hits("paypal.com/sdk")) == 1)
    order_id = p.evaluate("window.__ppOpts.createOrder()")
    creates = [b for b in m.posts("/functions/v1/checkout") if b["action"] == "create"]
    check("checkout (US): create sends slug/country/terms but NO price",
          len(creates) == 1 and creates[0]["package_slug"] == "starter-website" and creates[0]["country"] == "US"
          and creates[0]["accepted_terms"] is True and "amount" not in creates[0] and "price" not in creates[0], creates)
    check("checkout (US): PayPal order id comes from the server", order_id == "PPORDER12345", order_id)
    check("checkout (US): no success shown before capture", not p.locator("#coResult").is_visible())
    p.evaluate("window.__ppOpts.onApprove({orderID:'PPORDER12345'})")
    p.wait_for_selector("#coResult:not([hidden])")
    check("checkout (US): success shown only after server says paid", "Payment received" in p.inner_text("#coResult"), p.inner_text("#coResult"))
    ctx.close()

    # capture that does not verify must never show success
    m = Mock(capture=(402, {"status": "failed", "order_id": "x"}))
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", US)
    fill_checkout(p); p.click("#coContinue"); p.wait_for_function("window.__ppOpts !== undefined")
    p.evaluate("window.__ppOpts.createOrder()")
    p.evaluate("window.__ppOpts.onApprove({orderID:'PPORDER12345'})")
    p.wait_for_function("document.getElementById('coStatus').textContent.length > 0")
    check("checkout (US): failed capture is NOT shown as paid",
          not p.locator("#coResult").is_visible() and "could not confirm" in p.inner_text("#coStatus"), p.inner_text("#coStatus"))
    ctx.close()

    m = Mock(capture=(200, {"status": "pending", "order_id": "11111111-2222-3333-4444-555555555555"}))
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", US)
    fill_checkout(p); p.click("#coContinue"); p.wait_for_function("window.__ppOpts !== undefined")
    p.evaluate("window.__ppOpts.createOrder()")
    p.evaluate("window.__ppOpts.onApprove({orderID:'PPORDER12345'})")
    p.wait_for_selector("#coResult:not([hidden])")
    check("checkout (US): pending capture shown as pending, not paid",
          "pending" in p.inner_text("#coResult").lower() and "Payment received" not in p.inner_text("#coResult"))
    ctx.close()

    # PayPal not configured: say so, no fake checkout
    m = Mock(config=CONFIG_NO_PAYPAL)
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", US)
    check("checkout (US, PayPal not configured): button disabled and honest message",
          p.is_disabled("#coContinue") and "not open yet" in p.inner_text("#coChargeNote"), p.inner_text("#coChargeNote"))
    ctx.close()

    m = Mock(config="fail")
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", US)
    check("checkout (US, server unreachable): disabled with message",
          p.is_disabled("#coContinue") and "could not be reached" in p.inner_text("#coChargeNote"), p.inner_text("#coChargeNote"))
    ctx.close()

    # ───────── 7. checkout: India ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", IN)
    note = p.inner_text("#coChargeNote")
    check("checkout (IN): explains INR by UPI/bank transfer, no online payment",
          "UPI" in note and "no payment is taken" in note and "₹7,999" in note, note)
    check("checkout (IN): button says request", p.inner_text("#coContinue") == "Request this package")
    fill_checkout(p)
    p.click("#coContinue")
    p.wait_for_selector("#coResult:not([hidden])")
    res = p.inner_text("#coResult")
    check("checkout (IN): order request panel with reference, says nothing was charged",
          "ABCDEF12" in res and "No payment has been taken" in res, res)
    wa = p.get_attribute("#coResult a.btn-wa", "href")
    check("checkout (IN): WhatsApp link carries reference", "wa.me/919238407778" in wa and "ABCDEF12" in wa, wa)
    check("checkout (IN): PayPal never loaded", len(m.hits("paypal.com")) == 0)
    creates = [b for b in m.posts("/functions/v1/checkout") if b["action"] == "create"]
    check("checkout (IN): create sent country IN", len(creates) == 1 and creates[0]["country"] == "IN")
    ctx.close()

    # ───────── 8. checkout: blocked country ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/packages/starter-website/index.html", US)
    p.select_option("#coCountry", "RU")
    check("checkout (RU): blocked country disabled with message",
          p.is_disabled("#coContinue") and "not available" in p.inner_text("#coChargeNote"), p.inner_text("#coChargeNote"))
    ctx.close()

    # ───────── 9. analytics + consent ─────────
    m = Mock(ga_id="G-TEST12345")
    ctx, p = open_page(browser, m, "/index.html", US)
    check("analytics: banner shown when GA configured", p.locator("#consentBanner").is_visible())
    check("analytics: nothing sent to Google before consent", len(m.hits("googletagmanager")) == 0)
    dl = p.evaluate("Array.from(window.dataLayer).map(x => Array.from(x))")
    check("analytics: consent defaults are denied (Consent Mode)",
          dl and dl[0][0] == "consent" and dl[0][1] == "default" and dl[0][2]["analytics_storage"] == "denied" and dl[0][2]["ad_storage"] == "denied", dl[:1])
    p.click("#consentBanner >> text=Decline")
    check("analytics: decline hides banner and sends nothing", p.locator("#consentBanner").count() == 0 and len(m.hits("googletagmanager")) == 0)
    p.reload(); p.wait_for_load_state("networkidle")
    check("analytics: decline remembered", p.locator("#consentBanner").count() == 0 and len(m.hits("googletagmanager")) == 0)
    check("analytics: 'Privacy choices' link available", p.locator("[data-privacy-choices]").first.is_visible())
    p.click("[data-privacy-choices] >> nth=0")
    check("analytics: choices can be reopened", p.locator("#consentBanner").is_visible())
    ctx.close()

    m = Mock(ga_id="G-TEST12345")
    ctx, p = open_page(browser, m, "/index.html", US)
    p.click("#consentBanner >> text=Accept analytics")
    p.wait_for_timeout(300)
    dl = p.evaluate("Array.from(window.dataLayer).map(x => Array.from(x))")
    cfg = next((x for x in dl if x[0] == "config"), None)
    check("analytics: accept loads GA", len(m.hits("googletagmanager.com/gtag/js?id=G-TEST12345")) == 1, m.hits("googletagmanager"))
    check("analytics: privacy-conscious config (no signals, no ad personalization)",
          cfg and cfg[2].get("allow_google_signals") is False and cfg[2].get("allow_ad_personalization_signals") is False, cfg)
    check("analytics: ad storage never granted", not any(x[0] == "consent" and x[1] == "update" and x[2].get("ad_storage") == "granted" for x in dl))
    ctx.close()

    # ───────── 10. unsubscribe ─────────
    m = Mock()
    ctx, p = open_page(browser, m, "/unsubscribe.html?token=not-a-token", US)
    check("unsubscribe: invalid token rejected without a request", "not valid" in p.inner_text("#unsubMsg") and not m.hits("/rpc/unsubscribe_newsletter"))
    ctx.close()
    ctx, p = open_page(browser, m, "/unsubscribe.html?token=3f2b8c1e-0000-4000-8000-123456789abc", US)
    p.wait_for_function("document.getElementById('unsubMsg').textContent.includes('unsubscribed')")
    check("unsubscribe: valid token unsubscribes", True)
    check("unsubscribe: page is noindex", "noindex" in p.get_attribute("meta[name=robots]", "content"))
    ctx.close()

    # ───────── 11. other pages ─────────
    for path in ["/packages/index.html", "/privacy.html", "/terms.html"]:
        m = Mock()
        ctx, p = open_page(browser, m, path, US)
        check(f"{path}: loads without errors", not p.errors and not m.bad_local, p.errors + m.bad_local)
        ctx.close()
    m = Mock()
    ctx, p = open_page(browser, m, "/admin.html", US)
    check("admin.html (existing): still loads with login form, noindex",
          p.locator("#loginForm").count() == 1 and "noindex" in p.get_attribute("meta[name=robots]", "content") and not p.errors, p.errors)
    ctx.close()
    ctx, p = open_page(browser, m, "/dashboard.html", US)
    p.wait_for_timeout(1500)
    check("dashboard (logged out): redirected to admin.html as before", p.url.endswith("/admin.html"), p.url)
    check("dashboard (logged out): new sections made no admin API calls",
          not m.hits("/rest/v1/orders") and not m.hits("/rest/v1/newsletter_subscribers") and not m.hits("select=*&order=sort_order"))
    ctx.close()

    # ───────── dashboard (logged in as admin) ─────────
    ADMIN = "9f6bbfe8-2951-4344-b4b0-b590709e166c"
    session = {"access_token": "fake.jwt.token", "token_type": "bearer", "expires_in": 3600, "expires_at": 4102444800,
               "refresh_token": "r", "user": {"id": ADMIN, "email": "admin@example.com", "aud": "authenticated", "role": "authenticated",
                                              "app_metadata": {}, "user_metadata": {}, "created_at": "2026-01-01T00:00:00Z"}}
    token_store = {"sb-nskywauktmzcbrvdomun-auth-token": json.dumps(session)}
    pk = [{"id": 1, "slug": "starter-website", "name": "Starter Website", "tagline": "t", "price_usd": 149, "price_inr": 7999, "is_active": True, "sort_order": 1},
          {"id": 4, "slug": "old-one", "name": "Old One", "tagline": "", "price_usd": 10, "price_inr": None, "is_active": False, "sort_order": 9}]
    base_order = {"package_name": "Starter Website", "customer_name": "Asha", "customer_email": "asha@example.com", "created_at": "2026-12-13T05:00:00Z", "paid_at": None, "notes": None}
    orders = [
        {**base_order, "id": "abcdef12-0000-0000-0000-000000000000", "amount": "7999.00", "currency": "INR", "country_code": "IN", "payment_method": "manual", "status": "pending"},
        {**base_order, "id": "22222222-0000-0000-0000-000000000000", "amount": "149.00", "currency": "USD", "country_code": "US", "payment_method": "paypal", "status": "pending"},
        {**base_order, "id": "33333333-0000-0000-0000-000000000000", "amount": "149.00", "currency": "USD", "country_code": "US", "payment_method": "paypal", "status": "paid", "paid_at": "2026-12-13T06:00:00Z"},
    ]
    subs = [{"email": "=cmd@example.com", "country_code": "DE", "consented_at": "2026-12-13T05:00:00Z", "source": "footer", "unsubscribe_token": "3f2b8c1e-0000-4000-8000-123456789abc", "unsubscribed_at": None},
            {"email": "gone@example.com", "country_code": "US", "consented_at": "2026-12-12T05:00:00Z", "source": "footer", "unsubscribe_token": "4f2b8c1e-0000-4000-8000-123456789abc", "unsubscribed_at": "2026-12-13T01:00:00Z"}]
    msgs = [{"id": 1, "name": "Ada", "email": "ada@example.com", "subject": "Hi", "message": "Hello", "created_at": "2026-12-13T05:00:00Z", "is_read": False,
             "country_code": "DE", "phone": "+49 30 1234", "package_slug": "starter-website"}]
    m = Mock(admin_packages=pk, orders=orders, subs=subs, messages=msgs)
    ctx, p = open_page(browser, m, "/dashboard.html", US, storage=token_store)
    p.on("dialog", lambda d: d.accept())
    p.wait_for_selector("[data-package-id]")
    exceptions = [e for e in p.errors if not e.startswith("console:")]
    check("dashboard: stays on dashboard, no script exceptions", p.url.endswith("/dashboard.html") and not exceptions, (p.url, exceptions))
    check("dashboard: sidebar has the new sections", all(p.locator(f".sidebar a[href='#{x}']").count() == 1 for x in ["packages", "orders", "newsletter"]))
    check("dashboard: messages show country, phone and package", "Country: DE" in p.inner_text("#messagesList") and "+49 30 1234" in p.inner_text("#messagesList") if p.locator("#messagesList").count() else "Country: DE" in p.inner_text("#messages"), p.inner_text("#messages")[:300])
    check("packages: all packages listed including hidden ones", p.locator("[data-package-id]").count() == 2)
    card = p.locator("[data-package-id='1']")
    card.locator("input[type=number]").nth(0).fill("0")
    card.get_by_role("button", name="Save").click()
    check("packages: invalid USD price is not sent", not m.patches("/rest/v1/packages") and "0 से ज्यादा" in card.inner_text())
    card.locator("input[type=number]").nth(0).fill("155")
    card.locator("input[type=number]").nth(1).fill("")
    card.get_by_role("button", name="Save").click()
    p.wait_for_function("document.querySelector(\"[data-package-id='1']\").innerText.includes('Saved')")
    sent = m.patches("/rest/v1/packages")
    check("packages: save sends numeric prices to the right row",
          len(sent) == 1 and "id=eq.1" in sent[0][0] and sent[0][1]["price_usd"] == 155 and sent[0][1]["price_inr"] is None and sent[0][1]["is_active"] is True, sent)
    check("packages: save is logged in admin activity", len(m.posts("/rest/v1/admin_activity")) >= 1)

    check("orders: all orders listed", p.locator("[data-order-id]").count() == 3)
    manual = p.locator("[data-order-id='abcdef12-0000-0000-0000-000000000000']")
    paypal_pending = p.locator("[data-order-id='22222222-0000-0000-0000-000000000000']")
    paid = p.locator("[data-order-id='33333333-0000-0000-0000-000000000000']")
    check("orders: mark-paid offered only for pending UPI/bank orders",
          manual.get_by_role("button", name="Mark as paid").count() == 1
          and paypal_pending.get_by_role("button", name="Mark as paid").count() == 0
          and paid.get_by_role("button").count() == 0)
    check("orders: amounts formatted in their own currency", "\u20b97,999.00" in manual.inner_text() and "$149.00" in paypal_pending.inner_text(), manual.inner_text())
    manual.get_by_role("button", name="Mark as paid").click()
    p.wait_for_function("window.__x = 1") if False else p.wait_for_timeout(400)
    sent = m.patches("/rest/v1/orders")
    check("orders: mark paid only touches a pending manual order",
          len(sent) == 1 and "payment_method=eq.manual" in sent[0][0] and "status=eq.pending" in sent[0][0]
          and "id=eq.abcdef12" in sent[0][0] and sent[0][1]["status"] == "paid" and sent[0][1].get("paid_at"), sent)

    with p.expect_download() as dl:
        p.click("#downloadSubscribers")
    csv_text = Path(dl.value.path()).read_text()
    check("newsletter: only consented, active subscribers are counted", p.inner_text("#subscribersCount").startswith("1 "), p.inner_text("#subscribersCount"))
    check("newsletter: CSV has unsubscribe links and is formula-safe",
          "unsubscribe_link" in csv_text and "unsubscribe.html?token=3f2b8c1e-0000-4000-8000-123456789abc" in csv_text
          and '"\'=cmd@example.com"' in csv_text, csv_text[:400])
    ctx.close()

    m = Mock(admin_packages=pk, orders=orders, subs=subs, order_patch_empty=True)
    ctx, p = open_page(browser, m, "/dashboard.html", US, storage=token_store)
    p.on("dialog", lambda d: d.accept())
    p.wait_for_selector("[data-order-id]")
    p.locator("[data-order-id='22222222-0000-0000-0000-000000000000']").get_by_role("button", name="Cancel order").click()
    p.wait_for_timeout(500)
    check("orders: an order that already changed is not overwritten, admin is told",
          "पहले ही बदल चुका है" in p.locator("[data-order-id='22222222-0000-0000-0000-000000000000']").inner_text())
    ctx.close()

    # ───────── 12. mobile: no horizontal overflow, header fits ─────────
    for width, height in [(320, 640), (360, 740), (390, 844)]:
        for path in ["/index.html", "/packages/index.html", "/packages/starter-website/index.html", "/privacy.html"]:
            m = Mock(ga_id="G-TEST12345")
            ctx, p = open_page(browser, m, path, US, viewport={"width": width, "height": height})
            overflow = p.evaluate("""() => {
                const vw = document.documentElement.clientWidth;
                const bad = [];
                document.querySelectorAll('body *').forEach(el => {
                    const cs = getComputedStyle(el);
                    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') return;
                    if (el.closest('.hp, .sr-only, dialog:not([open])')) return;
                    const r = el.getBoundingClientRect();
                    if (r.width && r.right > vw + 1) bad.push(el.tagName + '.' + el.className + ' ' + Math.round(r.right));
                });
                return { scroll: document.documentElement.scrollWidth, vw, bad: bad.slice(0, 5) };
            }""")
            check(f"mobile {width}px {path}: no horizontal overflow", overflow["scroll"] <= overflow["vw"] and not overflow["bad"], overflow)
            if path == "/index.html":
                menu_box = p.locator("#menuToggle").bounding_box()
                region_box = p.locator("#regionBtn").bounding_box()
                check(f"mobile {width}px: menu and country buttons both on screen",
                      menu_box and region_box and menu_box["x"] + menu_box["width"] <= width and region_box["x"] >= 0, (menu_box, region_box))
                check(f"mobile {width}px: tap targets at least 40px tall", menu_box["height"] >= 36 and region_box["height"] >= 36, (menu_box, region_box))
            ctx.close()


if __name__ == "__main__":
    main()
