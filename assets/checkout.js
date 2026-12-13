/* Suraj Web: country-aware checkout for a package page.
   - India: no online payment (PayPal India is cross-border only). The visitor places an order request,
     then arranges UPI / bank transfer with us. Nothing is charged here.
   - Other countries: PayPal in USD. The server sets the amount and verifies the capture.
   - Blocked countries or PayPal not configured: we say so, and point to the enquiry form. */
(function () {
    "use strict";

    var SW = window.SW;
    var R = window.SWR;
    var form = document.getElementById("coForm");
    if (!SW || !R || !form) return;

    var CFG = SW.cfg;
    var slug = form.getAttribute("data-slug");
    var packageName = form.getAttribute("data-name");
    // Read at use time: live prices from the database may replace the built-in ones after load.
    function usdPrice() { return Number(form.getAttribute("data-price-usd")); }
    function inrPrice() { return form.getAttribute("data-price-inr") ? Number(form.getAttribute("data-price-inr")) : null; }

    var el = {
        name: document.getElementById("coName"),
        email: document.getElementById("coEmail"),
        country: document.getElementById("coCountry"),
        terms: document.getElementById("coTerms"),
        website: document.getElementById("coWebsite"),
        go: document.getElementById("coContinue"),
        status: document.getElementById("coStatus"),
        note: document.getElementById("coChargeNote"),
        mount: document.getElementById("paypalMount"),
        result: document.getElementById("coResult")
    };

    var serverConfig = null;      // null until loaded, or if unreachable
    var configLoaded = false;
    var locked = false;

    function say(text, state) {
        el.status.textContent = text;
        el.status.setAttribute("data-state", state || "");
    }

    function blocked(country) {
        return !!(serverConfig && serverConfig.blocked_countries && serverConfig.blocked_countries.indexOf(country) !== -1);
    }

    function mode() {
        var c = el.country.value;
        if (!c) return "choose";
        if (blocked(c)) return "blocked";
        if (c === "IN") return "manual";
        return "paypal";
    }

    function enquiryHint() {
        var a = document.createElement("a");
        a.href = (document.documentElement.getAttribute("data-root") || "") + "index.html?package=" + encodeURIComponent(slug) + "#contact";
        a.textContent = "send an enquiry";
        return a;
    }

    function refresh() {
        if (locked) return;
        var m = mode();
        var inr = inrPrice();
        var inrText = inr != null ? SW.fmt(inr, "INR") : null;
        el.note.textContent = "";
        el.go.disabled = false;

        if (m === "choose") {
            el.note.textContent = "Choose your country to see how payment works for you.";
            el.go.textContent = "Continue";
            el.go.disabled = true;
        } else if (m === "blocked") {
            el.note.textContent = "Online checkout is not available for " + SW.countryName(el.country.value) +
                ". Please use the enquiry form and we will see what is possible.";
            el.note.appendChild(document.createTextNode(" "));
            el.note.appendChild(enquiryHint());
            el.go.textContent = "Not available";
            el.go.disabled = true;
        } else if (m === "manual") {
            el.note.textContent = "Customers in India pay in INR" + (inrText ? " (" + inrText + ")" : "") +
                " by UPI or bank transfer. Online card and PayPal checkout is not offered for India. " +
                "This sends an order request; no payment is taken on this page.";
            el.go.textContent = "Request this package";
        } else {
            var ready = configLoaded && serverConfig && serverConfig.paypal_enabled;
            el.note.textContent = "You will be charged " + SW.fmt(usdPrice(), "USD") + " in US dollars through PayPal. " +
                "Your card issuer or PayPal may convert it to your local currency.";
            if (!ready) {
                el.go.disabled = true;
                if (!configLoaded) {
                    el.note.appendChild(document.createTextNode(" Checking payment options..."));
                } else {
                    // serverConfig is null when the checkout service could not be reached at all.
                    el.note.appendChild(document.createTextNode(serverConfig
                        ? " Online payment is not open yet. Please "
                        : " Online payment could not be reached right now. Please try again later or "));
                    el.note.appendChild(enquiryHint());
                    el.note.appendChild(document.createTextNode("."));
                }
            }
            el.go.textContent = "Continue to PayPal";
        }
    }

    function post(payload) {
        return fetch(CFG.CHECKOUT_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; });
        });
    }

    var ERRORS = {
        invalid_email: "That email address does not look right.",
        invalid_name: "Please enter your name.",
        invalid_country: "Please choose your country.",
        terms_required: "Please tick the box to accept the terms and privacy policy.",
        country_not_supported: "Online checkout is not available for your country.",
        too_many_requests: "Too many attempts. Please wait a while and try again.",
        package_not_found: "This package is not available right now.",
        payments_not_configured: "Online payment is not open yet. Please send an enquiry.",
        rate_unavailable: "The INR amount could not be confirmed right now. Please try again shortly or send an enquiry.",
        payment_provider_error: "PayPal could not start the payment. You have not been charged. Please try again."
    };

    function createOrder() {
        return post({
            action: "create",
            package_slug: slug,
            name: el.name.value.trim(),
            email: el.email.value.trim(),
            country: el.country.value,
            accepted_terms: el.terms.checked,
            website: el.website.value
        }).then(function (res) {
            if (res.status >= 400 || res.body.error) {
                var err = new Error(res.body.error || "request_failed");
                err.code = res.body.error || "request_failed";
                throw err;
            }
            return res.body;
        });
    }

    function lockForm() {
        locked = true;
        [el.name, el.email, el.country, el.terms].forEach(function (f) { f.disabled = true; });
        el.go.hidden = true;
    }

    function panel(title, lines, extra) {
        el.result.textContent = "";
        el.result.hidden = false;
        var h = document.createElement("h3");
        h.textContent = title;
        el.result.appendChild(h);
        lines.forEach(function (t) {
            var p = document.createElement("p");
            p.textContent = t;
            el.result.appendChild(p);
        });
        if (extra) el.result.appendChild(extra);
        el.result.focus();
    }

    function showManual(order) {
        form.hidden = true;
        var text = "Hi Suraj Web, I requested the " + order.package_name + " package (order ref " + order.reference +
            ") for " + SW.fmt(Number(order.amount), "INR") + ". Please share the UPI / bank details.";
        var a = document.createElement("a");
        a.className = "btn btn-wa";
        a.textContent = "Message us on WhatsApp";
        a.href = "https://wa.me/" + CFG.WHATSAPP_NUMBER + "?text=" + encodeURIComponent(text);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        panel("Order request received", [
            "Reference: " + order.reference,
            "Package: " + order.package_name + " (" + SW.fmt(Number(order.amount), "INR") + ").",
            "No payment has been taken. Message us on WhatsApp with this reference and we will share UPI or bank details and confirm the plan before work starts."
        ], a);
    }

    function showPaid(info) {
        form.hidden = true;
        panel("Payment received, thank you", [
            "Package: " + (info.package_name || packageName) + ".",
            "Order reference: " + String(info.order_id || "").slice(0, 8).toUpperCase(),
            "PayPal sends you a receipt by email. We will contact you at " + el.email.value.trim() + " to start the plan and requirements."
        ]);
    }

    function loadPayPal(clientId) {
        return new Promise(function (resolve, reject) {
            if (window.paypal) { resolve(window.paypal); return; }
            var s = document.createElement("script");
            s.src = "https://www.paypal.com/sdk/js?client-id=" + encodeURIComponent(clientId) +
                "&currency=USD&intent=capture&components=buttons";
            s.onload = function () { window.paypal ? resolve(window.paypal) : reject(new Error("paypal missing")); };
            s.onerror = function () { reject(new Error("paypal script failed")); };
            document.head.appendChild(s);
        });
    }

    function startPayPal() {
        lockForm();
        say("Loading PayPal...", "");
        loadPayPal(serverConfig.paypal_client_id).then(function (paypal) {
            say("", "");
            paypal.Buttons({
                style: { layout: "vertical", shape: "rect", label: "pay" },
                createOrder: function () {
                    return createOrder().then(function (order) {
                        if (order.mode !== "paypal" || !order.paypal_order_id) throw new Error("unexpected_response");
                        return order.paypal_order_id;
                    });
                },
                onApprove: function (data) {
                    say("Confirming your payment...", "");
                    return post({ action: "capture", paypal_order_id: data.orderID }).then(function (res) {
                        var b = res.body;
                        if (b.status === "paid") { el.mount.hidden = true; say("", ""); showPaid(b); return; }
                        if (b.status === "pending") {
                            el.mount.hidden = true;
                            say("", "");
                            form.hidden = true;
                            panel("Payment pending", [
                                "PayPal is still reviewing this payment, so it is not confirmed yet.",
                                "Order reference: " + String(b.order_id || "").slice(0, 8).toUpperCase() + ". We will contact you once PayPal confirms it."
                            ]);
                            return;
                        }
                        say("We could not confirm the payment. If PayPal shows a charge, message us with your PayPal receipt and we will sort it out.", "error");
                    }).catch(function () {
                        say("We could not confirm the payment right now. If PayPal shows a charge, message us with your PayPal receipt.", "error");
                    });
                },
                onCancel: function () { say("Payment cancelled. You have not been charged.", ""); },
                onError: function (err) {
                    console.error("PayPal error:", err && err.message);
                    var code = err && err.code;
                    say(ERRORS[code] || "Something went wrong with PayPal. Please try again, or send us an enquiry.", "error");
                }
            }).render("#paypalMount");
            el.mount.hidden = false;
        }).catch(function (e) {
            console.error(e.message);
            locked = false;
            [el.name, el.email, el.country, el.terms].forEach(function (f) { f.disabled = false; });
            el.go.hidden = false;
            say("PayPal could not be loaded. Please check your connection or disable content blockers, then try again.", "error");
        });
    }

    form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (!form.reportValidity()) return;
        var m = mode();

        if (m === "paypal") {
            if (!(serverConfig && serverConfig.paypal_enabled)) return;
            startPayPal();
            return;
        }
        if (m !== "manual") return;

        el.go.disabled = true;
        say("Sending your request...", "");
        createOrder().then(function (order) {
            if (order.mode !== "manual") throw new Error("unexpected_response");
            say("", "");
            showManual(order);
        }).catch(function (e) {
            say(ERRORS[e.code] || "Your request was not sent. Check your connection and try again.", "error");
            el.go.disabled = false;
        });
    });

    el.country.addEventListener("change", function () {
        R.setCountry(el.country.value);
        refresh();
    });
    document.addEventListener("sw:prices", refresh);
    document.addEventListener("sw:region", function () {
        if (locked) return;
        if (el.country.value !== R.country) el.country.value = R.country;
        refresh();
    });

    SW.fillCountrySelect(el.country, R.country, "Select your country");
    refresh();

    SW.config().then(function (c) {
        serverConfig = c;
        configLoaded = true;
        refresh();
    });
})();
