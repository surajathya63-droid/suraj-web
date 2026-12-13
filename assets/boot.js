/* Suraj Web: region state. Loaded in <head> (blocking, tiny) so the page paints with the right
   country-specific elements already shown or hidden. A country guess is only a default; the
   visitor can change it, and only an explicit choice is saved (in this browser's localStorage). */
(function () {
    "use strict";

    function get(key) {
        try { return window.localStorage.getItem(key); } catch (e) { return null; }
    }
    function put(key, value) {
        try { window.localStorage.setItem(key, value); } catch (e) { /* storage blocked: fine */ }
    }

    function guessCountry() {
        try {
            var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
            if (tz === "Asia/Calcutta" || tz === "Asia/Kolkata") return "IN";
        } catch (e) { /* ignore */ }
        var langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ""];
        for (var i = 0; i < langs.length; i++) {
            var m = /^[a-z]{2,3}-([A-Za-z]{2})$/.exec(langs[i]);
            if (m) return m[1].toUpperCase();
        }
        return "";
    }

    function defaultCurrency(country) {
        return country === "IN" ? "INR" : "USD";
    }

    var savedCountry = get("sw_country");
    var savedCurrency = get("sw_currency");
    var country = /^[A-Z]{2}$/.test(savedCountry || "") ? savedCountry : guessCountry();
    var currencyChosen = savedCurrency === "INR" || savedCurrency === "USD";
    var currency = currencyChosen ? savedCurrency : defaultCurrency(country);

    function apply() {
        var root = document.documentElement;
        root.setAttribute("data-country", country);
        root.setAttribute("data-currency", currency);
    }

    function announce() {
        apply();
        document.dispatchEvent(new CustomEvent("sw:region"));
    }

    window.SWR = {
        get country() { return country; },
        get currency() { return currency; },
        setCountry: function (code) {
            code = String(code || "").toUpperCase();
            if (code && !/^[A-Z]{2}$/.test(code)) return;
            country = code;
            if (code) put("sw_country", code);
            if (!currencyChosen) currency = defaultCurrency(country);
            announce();
        },
        setCurrency: function (cur) {
            if (cur !== "INR" && cur !== "USD") return;
            currency = cur;
            currencyChosen = true;
            put("sw_currency", cur);
            announce();
        }
    };

    apply();
})();
