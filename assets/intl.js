/* Suraj Web: international features shared by every page.
   Region picker, price display (INR/USD), exchange-rate note, WhatsApp links, share buttons,
   privacy-first analytics consent, and the newsletter form. Needs assets/config.js and boot.js. */
(function () {
    "use strict";

    var CFG = window.SW_CONFIG || {};
    var R = window.SWR;

    var CODES = ("AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ " +
        "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
        "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG " +
        "KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU " +
        "MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
        "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG " +
        "US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW").split(" ");

    var displayNames = null;
    try { displayNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch (e) { /* old browser */ }

    function countryName(code) {
        try { return (displayNames && displayNames.of(code)) || code; } catch (e) { return code; }
    }

    function fillCountrySelect(select, selected, placeholder) {
        var list = CODES.map(function (c) { return { code: c, name: countryName(c) }; })
            .sort(function (a, b) { return a.name.localeCompare(b.name, "en"); });
        select.textContent = "";
        var first = document.createElement("option");
        first.value = "";
        first.textContent = placeholder || "Select your country";
        select.appendChild(first);
        list.forEach(function (c) {
            var o = document.createElement("option");
            o.value = c.code;
            o.textContent = c.name;
            select.appendChild(o);
        });
        select.value = selected || "";
    }

    function readStore(key) {
        try { return window.localStorage.getItem(key); } catch (e) { return null; }
    }
    function writeStore(key, value) {
        try { window.localStorage.setItem(key, value); } catch (e) { /* ignore */ }
    }

    /* ───────── server config + exchange rate (real data, never invented) ───────── */

    var configPromise = null;
    function loadConfig() {
        if (!configPromise) {
            configPromise = CFG.CHECKOUT_URL
                ? fetch(CFG.CHECKOUT_URL, { headers: { accept: "application/json" } })
                    .then(function (r) { if (!r.ok) throw new Error("status " + r.status); return r.json(); })
                    .catch(function (e) { console.warn("Checkout config unavailable:", e.message); return null; })
                : Promise.resolve(null);
        }
        return configPromise;
    }

    function fmt(amount, currency) {
        var whole = Math.abs(amount - Math.round(amount)) < 0.005;
        return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
            style: "currency",
            currency: currency,
            minimumFractionDigits: whole ? 0 : 2,
            maximumFractionDigits: whole ? 0 : 2
        }).format(amount);
    }

    var rate = null; // { value, date, source, stale }

    /* Prices in the page HTML are a built-in fallback. The live prices in the `packages` table win, so a
       price changed in Supabase shows on the site without a rebuild (the server charges from that table). */
    function loadLivePrices() {
        var holders = document.querySelectorAll("[data-slug]");
        if (!CFG.SUPABASE_URL || !holders.length) return Promise.resolve();
        return fetch(CFG.SUPABASE_URL + "/rest/v1/packages?select=slug,price_usd,price_inr&is_active=eq.true", {
            headers: { apikey: CFG.SUPABASE_KEY, accept: "application/json" }
        }).then(function (r) {
            if (!r.ok) throw new Error("status " + r.status);
            return r.json();
        }).then(function (rows) {
            var bySlug = {};
            rows.forEach(function (row) { bySlug[row.slug] = row; });
            holders.forEach(function (holder) {
                var row = bySlug[holder.getAttribute("data-slug")];
                if (!row) return;
                var usd = Number(row.price_usd).toFixed(2);
                var inr = row.price_inr == null ? null : Number(row.price_inr).toFixed(2);
                holder.querySelectorAll("[data-usd]").forEach(function (el) {
                    el.setAttribute("data-usd", usd);
                    if (inr === null) el.removeAttribute("data-inr"); else el.setAttribute("data-inr", inr);
                });
                if (holder.hasAttribute("data-price-usd")) {
                    holder.setAttribute("data-price-usd", usd);
                    if (inr === null) holder.removeAttribute("data-price-inr"); else holder.setAttribute("data-price-inr", inr);
                }
            });
        }).catch(function (e) {
            console.warn("Live prices unavailable, showing built-in prices:", e.message);
        });
    }

    function renderPrices() {
        var cur = R.currency;
        var converted = false;
        var fellBack = false;

        document.querySelectorAll("[data-usd]").forEach(function (el) {
            var usd = Number(el.getAttribute("data-usd"));
            var inr = el.getAttribute("data-inr");
            var text;
            if (cur === "INR") {
                if (inr) {
                    text = fmt(Number(inr), "INR");
                } else if (rate) {
                    text = "≈ " + fmt(Math.round(usd * rate.value), "INR");
                    converted = true;
                } else {
                    text = fmt(usd, "USD");
                    fellBack = true;
                }
            } else {
                text = fmt(usd, "USD");
            }
            el.textContent = text;
        });

        var note;
        var rateText = rate
            ? "1 USD = " + fmt(rate.value, "INR") + " (" + rate.date + ", " + rate.source + (rate.stale ? ", may be out of date" : "") + ")"
            : "";
        if (cur === "INR" && converted) {
            note = "Amounts marked ≈ are converted from USD at " + rateText + ". The exact INR amount is confirmed before you pay.";
        } else if (cur === "INR" && fellBack) {
            note = "A live INR conversion is not available right now, so these prices are shown in USD.";
        } else if (cur === "INR") {
            note = "INR prices are fixed list prices." + (rate ? " Reference rate: " + rateText + "." : "");
        } else {
            note = rate ? "Reference rate: " + rateText + "." : "";
        }
        document.querySelectorAll("[data-rate-note]").forEach(function (el) { el.textContent = note; });
    }

    /* ───────── region picker ───────── */

    function regionLabels() {
        var c = R.country;
        return {
            long: (c ? countryName(c) : "Select country") + " · " + (R.currency === "INR" ? "₹ INR" : "$ USD"),
            short: (c || "—") + " · " + R.currency
        };
    }

    function injectRegionPicker() {
        var header = document.querySelector(".site-header .wrap");
        if (!header || document.getElementById("regionBtn")) return;

        var holder = document.createElement("div");
        holder.className = "region";

        var btn = document.createElement("button");
        btn.type = "button";
        btn.id = "regionBtn";
        btn.className = "region-btn";
        btn.setAttribute("aria-haspopup", "dialog");
        btn.setAttribute("aria-label", "Choose country and currency");
        var longSpan = document.createElement("span");
        longSpan.className = "region-long";
        var shortSpan = document.createElement("span");
        shortSpan.className = "region-short";
        btn.appendChild(longSpan);
        btn.appendChild(shortSpan);
        holder.appendChild(btn);

        var dlg = document.createElement("dialog");
        dlg.id = "regionDialog";
        dlg.className = "region-dialog";
        dlg.setAttribute("aria-labelledby", "regionTitle");

        var form = document.createElement("form");
        form.method = "dialog";

        var h = document.createElement("h2");
        h.id = "regionTitle";
        h.textContent = "Country and currency";

        var l1 = document.createElement("label");
        l1.setAttribute("for", "regionCountry");
        l1.textContent = "Country";
        var selC = document.createElement("select");
        selC.id = "regionCountry";

        var l2 = document.createElement("label");
        l2.setAttribute("for", "regionCurrency");
        l2.textContent = "Show prices in";
        var selX = document.createElement("select");
        selX.id = "regionCurrency";
        [["INR", "₹ INR, Indian rupee"], ["USD", "$ USD, US dollar"]].forEach(function (p) {
            var o = document.createElement("option");
            o.value = p[0];
            o.textContent = p[1];
            selX.appendChild(o);
        });

        var p = document.createElement("p");
        p.className = "small muted";
        p.textContent = "Customers in India pay in INR by UPI or bank transfer. Customers elsewhere pay in USD through PayPal. " +
            "Your choice is saved in this browser only.";

        var done = document.createElement("button");
        done.className = "btn";
        done.value = "ok";
        done.textContent = "Done";

        [h, l1, selC, l2, selX, p, done].forEach(function (n) { form.appendChild(n); });
        dlg.appendChild(form);
        holder.appendChild(dlg);

        var toggle = document.getElementById("menuToggle");
        if (toggle && toggle.parentNode === header) header.insertBefore(holder, toggle);
        else header.appendChild(holder);

        function sync() {
            var l = regionLabels();
            longSpan.textContent = l.long;
            shortSpan.textContent = l.short;
            fillCountrySelect(selC, R.country, "Select your country");
            selX.value = R.currency;
        }

        btn.addEventListener("click", function () {
            sync();
            if (typeof dlg.showModal === "function") dlg.showModal();
            else dlg.setAttribute("open", "");
        });
        selC.addEventListener("change", function () { R.setCountry(selC.value); selX.value = R.currency; });
        selX.addEventListener("change", function () { R.setCurrency(selX.value); });
        dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });

        document.addEventListener("sw:region", sync);
        sync();
    }

    /* ───────── WhatsApp links ───────── */

    function setupWhatsApp() {
        var num = CFG.WHATSAPP_NUMBER;
        document.querySelectorAll("[data-wa]").forEach(function (a) {
            if (!num) return;
            var text = a.getAttribute("data-wa-text");
            a.href = "https://wa.me/" + num + (text ? "?text=" + encodeURIComponent(text) : "");
            a.target = "_blank";
            a.rel = "noopener noreferrer";
        });
    }

    /* ───────── share buttons (plain links, no third-party scripts) ───────── */

    function setupShare() {
        document.querySelectorAll("[data-copy-link]").forEach(function (btn) {
            btn.addEventListener("click", function () {
                var url = btn.getAttribute("data-url") || window.location.href;
                var done = function () {
                    var old = btn.textContent;
                    btn.textContent = "Link copied";
                    setTimeout(function () { btn.textContent = old; }, 2000);
                };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(url).then(done, function () { window.prompt("Copy this link:", url); });
                } else {
                    window.prompt("Copy this link:", url);
                }
            });
        });
        document.querySelectorAll("[data-native-share]").forEach(function (btn) {
            if (!navigator.share) return;
            btn.hidden = false;
            btn.addEventListener("click", function () {
                navigator.share({
                    title: btn.getAttribute("data-title") || document.title,
                    url: btn.getAttribute("data-url") || window.location.href
                }).catch(function () { /* user cancelled */ });
            });
        });
    }

    /* ───────── analytics: Google Analytics 4 only after explicit consent ───────── */

    var gaLoaded = false;

    function initAnalytics() {
        var id = CFG.GA_ID;
        if (!id || !/^G-[A-Z0-9]{4,}$/.test(id)) return; // not configured: no banner, nothing loads

        window.dataLayer = window.dataLayer || [];
        function gtag() { window.dataLayer.push(arguments); }
        window.gtag = gtag;
        gtag("consent", "default", {
            analytics_storage: "denied",
            ad_storage: "denied",
            ad_user_data: "denied",
            ad_personalization: "denied"
        });

        function loadGA() {
            if (gaLoaded) return;
            gaLoaded = true;
            window["ga-disable-" + id] = false;
            gtag("consent", "update", { analytics_storage: "granted" });
            gtag("js", new Date());
            gtag("config", id, { allow_google_signals: false, allow_ad_personalization_signals: false });
            var s = document.createElement("script");
            s.async = true;
            s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
            document.head.appendChild(s);
        }

        function revoke() {
            window["ga-disable-" + id] = true;
            if (window.gtag) gtag("consent", "update", { analytics_storage: "denied" });
            document.cookie.split(";").forEach(function (c) {
                var name = c.split("=")[0].trim();
                if (name === "_ga" || name.indexOf("_ga_") === 0) {
                    document.cookie = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
                }
            });
        }

        function choose(value) {
            writeStore("sw_consent", value);
            if (value === "granted") loadGA(); else revoke();
            var b = document.getElementById("consentBanner");
            if (b) b.remove();
        }

        function showBanner() {
            if (document.getElementById("consentBanner")) return;
            var box = document.createElement("div");
            box.id = "consentBanner";
            box.className = "consent";
            box.setAttribute("role", "region");
            box.setAttribute("aria-label", "Privacy choices");

            var p = document.createElement("p");
            p.textContent = "May we use Google Analytics to count visits and see which pages are useful? " +
                "It sets cookies only if you accept. No advertising cookies are used.";
            var a = document.createElement("a");
            a.href = (document.documentElement.getAttribute("data-root") || "") + "privacy.html";
            a.textContent = " Privacy policy";
            p.appendChild(a);

            var row = document.createElement("div");
            row.className = "consent-actions";
            var no = document.createElement("button");
            no.type = "button";
            no.className = "btn btn-quiet";
            no.textContent = "Decline";
            var yes = document.createElement("button");
            yes.type = "button";
            yes.className = "btn";
            yes.textContent = "Accept analytics";
            no.addEventListener("click", function () { choose("denied"); });
            yes.addEventListener("click", function () { choose("granted"); });
            row.appendChild(no);
            row.appendChild(yes);

            box.appendChild(p);
            box.appendChild(row);
            document.body.appendChild(box);
        }

        var saved = readStore("sw_consent");
        if (saved === "granted") loadGA();
        else if (saved !== "denied") showBanner();

        document.querySelectorAll("[data-privacy-choices]").forEach(function (el) {
            el.hidden = false;
            el.addEventListener("click", function (e) { e.preventDefault(); showBanner(); });
        });
    }

    /* ───────── newsletter (consent required, recorded) ───────── */

    function setupNewsletter() {
        document.querySelectorAll("form[data-newsletter]").forEach(function (form) {
            var status = form.querySelector("[data-status]");
            var button = form.querySelector("button[type=submit]");
            function say(text, state) {
                if (!status) return;
                status.textContent = text;
                status.setAttribute("data-state", state || "");
            }

            form.addEventListener("submit", function (event) {
                event.preventDefault();
                var email = form.elements.email.value.trim();
                var consent = form.elements.consent.checked;
                var consentLabel = form.querySelector("[data-consent-text]");
                if (form.elements.website && form.elements.website.value) { say("Thanks, you are subscribed.", "ok"); return; } // honeypot
                if (!consent) { say("Please tick the box to agree before subscribing.", "error"); return; }
                if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) { say("Enter a valid email address.", "error"); return; }

                button.disabled = true;
                say("Subscribing...", "");

                fetch(CFG.SUPABASE_URL + "/rest/v1/newsletter_subscribers", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        apikey: CFG.SUPABASE_KEY,
                        Prefer: "return=minimal"
                    },
                    body: JSON.stringify({
                        email: email,
                        country_code: R.country || null,
                        consent: true,
                        consent_text: (consentLabel ? consentLabel.textContent : "Newsletter consent").trim().slice(0, 500),
                        source: form.getAttribute("data-source") || "website"
                    })
                }).then(function (r) {
                    if (r.status === 201) {
                        say("Thanks, you are subscribed. You can unsubscribe at any time.", "ok");
                        form.reset();
                    } else if (r.status === 409) {
                        say("This email is already subscribed.", "ok");
                    } else {
                        throw new Error("status " + r.status);
                    }
                }).catch(function (e) {
                    console.error("Newsletter error:", e.message);
                    say("Could not subscribe right now. Please try again later.", "error");
                }).then(function () { button.disabled = false; });
            });
        });
    }

    /* ───────── start ───────── */

    window.SW = {
        cfg: CFG,
        config: loadConfig,
        fmt: fmt,
        countryName: countryName,
        fillCountrySelect: fillCountrySelect,
        rate: function () { return rate; }
    };

    document.addEventListener("DOMContentLoaded", function () {
        injectRegionPicker();
        setupWhatsApp();
        setupShare();
        setupNewsletter();
        initAnalytics();
        renderPrices();

        document.addEventListener("sw:region", renderPrices);

        loadConfig().then(function (c) {
            rate = c && c.rate ? { value: c.rate.value, date: c.rate.date, source: c.rate.source, stale: !!c.rate.stale } : null;
            renderPrices();
            document.dispatchEvent(new CustomEvent("sw:config"));
        });

        loadLivePrices().then(function () {
            renderPrices();
            document.dispatchEvent(new CustomEvent("sw:prices"));
        });
    });
})();
