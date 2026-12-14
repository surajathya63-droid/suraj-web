#!/usr/bin/env node
/* Static page generator for the Suraj Web marketplace (runs on your machine or in CI; no dependencies).
 *
 *   node tools/build.mjs                  uses data/packages.json
 *   node tools/build.mjs --from-supabase  first refreshes data/packages.json from the live `packages` table
 *
 * Writes: assets/config.js, packages/**, privacy.html, terms.html, unsubscribe.html,
 *         sitemap.xml, robots.txt, and the marked sections of index.html.
 * Change prices or text in Supabase (table `packages`), then run with --from-supabase and commit.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const site = JSON.parse(await readFile(path.join(ROOT, "site.config.json"), "utf8"));
const SITE = site.siteUrl.replace(/\/+$/, "");

if (process.argv.includes("--from-supabase")) {
    const res = await fetch(`${site.supabaseUrl}/rest/v1/packages?select=slug,name,tagline,description,features,price_usd,price_inr,delivery_days,sort_order&is_active=eq.true&order=sort_order`, {
        headers: { apikey: site.supabaseKey },
    });
    if (!res.ok) throw new Error(`Could not read packages from Supabase: HTTP ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) throw new Error("Supabase returned no active packages; refusing to overwrite data/packages.json");
    await writeFile(path.join(ROOT, "data/packages.json"), JSON.stringify(rows, null, 2) + "\n");
    console.log(`Refreshed data/packages.json (${rows.length} packages)`);
}

const packages = JSON.parse(await readFile(path.join(ROOT, "data/packages.json"), "utf8"))
    .sort((a, b) => a.sort_order - b.sort_order);

/* ───────── helpers ───────── */

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const enc = encodeURIComponent;
const usdText = (n) => "$" + (Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2));
const jsonLd = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;
const money2 = (n) => Number(n).toFixed(2);
const OG = `${SITE}/${site.ogImage}`;
const ICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23ffb000'/%3E%3Ctext x='16' y='23' font-family='Arial' font-size='20' font-weight='700' text-anchor='middle' fill='%232b1b00'%3ES%3C/text%3E%3C/svg%3E";

async function write(rel, content) {
    const file = path.join(ROOT, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
    console.log("wrote", rel);
}

/* Shared SEO block: canonical, hreflang, Open Graph, Twitter. One English version of each page;
   regional pricing is chosen in the browser, so every English locale points at the same URL. */
function seoBlock({ url, title, description, ogType = "website" }) {
    return [
        `<link rel="canonical" href="${url}">`,
        `<link rel="alternate" hreflang="en" href="${url}">`,
        `<link rel="alternate" hreflang="en-IN" href="${url}">`,
        `<link rel="alternate" hreflang="en-US" href="${url}">`,
        `<link rel="alternate" hreflang="x-default" href="${url}">`,
        `<meta property="og:site_name" content="${esc(site.brand)}">`,
        `<meta property="og:type" content="${ogType}">`,
        `<meta property="og:title" content="${esc(title)}">`,
        `<meta property="og:description" content="${esc(description)}">`,
        `<meta property="og:url" content="${url}">`,
        `<meta property="og:image" content="${OG}">`,
        `<meta property="og:image:width" content="1200">`,
        `<meta property="og:image:height" content="630">`,
        `<meta property="og:locale" content="en_US">`,
        `<meta property="og:locale:alternate" content="en_IN">`,
        `<meta name="twitter:card" content="summary_large_image">`,
        `<meta name="twitter:title" content="${esc(title)}">`,
        `<meta name="twitter:description" content="${esc(description)}">`,
        `<meta name="twitter:image" content="${OG}">`,
    ].join("\n    ");
}

const orgLd = {
    "@context": "https://schema.org",
    "@type": "ProfessionalService",
    name: site.brand,
    url: SITE + "/",
    image: OG,
    description: "Web developer building fast, mobile-friendly websites and online stores for businesses in India and worldwide.",
    areaServed: ["IN", "US", "GB", "CA", "AU", "AE", "SG"].map((c) => ({ "@type": "Country", name: c })),
    availableLanguage: "English",
    contactPoint: [{ "@type": "ContactPoint", contactType: "sales", availableLanguage: "English", url: `${SITE}/index.html#contact` }],
};

function head({ root, title, description, path: p, ogType, ld = [], noindex = false }) {
    const url = `${SITE}/${p}`;
    return `<!DOCTYPE html>
<html lang="en" data-root="${root}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}">
    <meta name="theme-color" content="#08162a">
    <meta name="robots" content="${noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large"}">
    ${seoBlock({ url, title, description, ogType })}
    <link rel="icon" href="${ICON}">
    <link rel="stylesheet" href="${root}assets/fonts.css">
    <link rel="stylesheet" href="${root}style.css">
    <link rel="stylesheet" href="${root}assets/intl.css">
    <script src="${root}assets/config.js"></script>
    <script src="${root}assets/boot.js"></script>
    <script src="${root}assets/intl.js" defer></script>
    <script src="${root}assets/menu.js" defer></script>
    <script src="${root}assets/support-widget.js" data-endpoint="${site.supabaseUrl}/functions/v1/support-chat" data-name="Suraj Web Support" data-bottom="84" defer></script>
    ${ld.map(jsonLd).join("\n    ")}
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header">
    <div class="wrap">
        <a href="${root}index.html" class="brand"><span class="brand-mark" aria-hidden="true">S</span><span class="brand-text">${esc(site.brand)}</span></a>
        <button class="menu-toggle" id="menuToggle" aria-expanded="false" aria-controls="navMenu">Menu</button>
        <nav class="nav" id="navMenu" aria-label="Main">
            <a href="${root}index.html#services">Services</a>
            <a href="${root}packages/">Packages</a>
            <a href="${root}index.html#about">About</a>
            <a href="${root}index.html#contact" class="nav-cta">Get in touch</a>
        </nav>
    </div>
</header>
`;
}

function newsletterBlock(root) {
    return `<section class="footer-news" aria-labelledby="newsTitle">
            <h3 id="newsTitle">Newsletter</h3>
            <p>Occasional emails about websites for small businesses. No spam, and you can unsubscribe at any time.</p>
            <form data-newsletter data-source="footer" novalidate>
                <div class="hp" aria-hidden="true"><label>Website <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
                <div class="row">
                    <label class="sr-only" for="newsEmail">Email address</label>
                    <input type="email" id="newsEmail" name="email" placeholder="you@example.com" required maxlength="254" autocomplete="email">
                    <button type="submit" class="btn">Subscribe</button>
                </div>
                <label class="check"><input type="checkbox" name="consent" required><span data-consent-text>I agree to receive occasional emails from ${esc(site.brand)} about web design tips and offers. I can unsubscribe at any time. See the <a href="${root}privacy.html">privacy policy</a>.</span></label>
                <p class="status" data-status aria-live="polite"></p>
            </form>
        </section>`;
}

function footer(root) {
    return `
<footer class="site-footer">
    <div class="wrap">
        <a href="${root}index.html" class="brand"><span class="brand-mark" aria-hidden="true">S</span>${esc(site.brand)}</a>
        <nav class="footer-nav" aria-label="Footer">
            <a href="${root}packages/">Packages</a>
            <a href="${root}privacy.html">Privacy</a>
            <a href="${root}terms.html">Terms</a>
            <a href="${root}index.html#contact">Contact</a>
            <button type="button" class="footer-link-btn" data-privacy-choices hidden>Privacy choices</button>
        </nav>
        ${newsletterBlock(root)}
        <p class="copy">&copy; ${new Date().getFullYear()} ${esc(site.brand)}. All rights reserved.</p>
    </div>
</footer>
<a href="https://wa.me/${site.whatsappNumber}" class="whatsapp-btn" data-wa data-show-for="IN" target="_blank" rel="noopener noreferrer">WhatsApp</a>
</body>
</html>
`;
}

function packageCard(p, root) {
    return `<article class="pkg" data-slug="${p.slug}">
                <h3>${esc(p.name)}</h3>
                <p class="tagline">${esc(p.tagline)}</p>
                <span class="price" data-usd="${money2(p.price_usd)}"${p.price_inr != null ? ` data-inr="${money2(p.price_inr)}"` : ""}>${usdText(p.price_usd)}</span>
                <span class="price-sub">one-time price${p.delivery_days ? `, about ${p.delivery_days} days` : ""}</span>
                <ul class="ticks">
${p.features.slice(0, 4).map((f) => `                    <li>${esc(f)}</li>`).join("\n")}
                </ul>
                <a class="btn" href="${root}packages/${p.slug}/">View details<span class="sr-only"> for ${esc(p.name)}</span></a>
            </article>`;
}

/* ───────── pages ───────── */

function packagesIndexPage() {
    const root = "../";
    const title = `Website packages and prices | ${site.brand}`;
    const description = "Fixed-price website packages for small businesses: one-page sites, multi-page business websites and online stores. Prices in INR for India and USD worldwide.";
    const ld = [
        {
            "@context": "https://schema.org", "@type": "ItemList", name: "Website packages",
            itemListElement: packages.map((p, i) => ({ "@type": "ListItem", position: i + 1, url: `${SITE}/packages/${p.slug}/`, name: p.name })),
        },
        { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: SITE + "/" },
            { "@type": "ListItem", position: 2, name: "Packages", item: `${SITE}/packages/` } ] },
    ];
    return head({ root, title, description, path: "packages/", ld }) + `
<main id="main">
    <div class="page-head">
        <div class="wrap">
            <h1>Website packages</h1>
            <p class="lead">Fixed-price packages for customers in India and around the world. Pick one, or tell me what you need and I will suggest the right fit.</p>
        </div>
    </div>
    <section class="band band-white" style="padding-top:56px">
        <div class="wrap">
            <p class="rate-note" data-rate-note></p>
            <div class="pkg-grid" style="margin-top:20px">
            ${packages.map((p) => packageCard(p, root)).join("\n            ")}
            </div>
            <p class="ask">Not sure which package fits? <a href="${root}index.html#contact">Send an enquiry</a><span data-show-for="IN"> or <a href="#" data-wa data-wa-text="Hi Suraj Web, I would like help choosing a website package.">message us on WhatsApp</a></span>.</p>
        </div>
    </section>
</main>
` + footer(root);
}

function shareLinks(p, url) {
    const text = `${p.name} by ${site.brand}`;
    const link = (href, label) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (opens in a new tab)</span></a>`;
    return `<div class="share" role="group" aria-label="Share this package">
                ${link(`https://wa.me/?text=${enc(text + " " + url)}`, "WhatsApp")}
                ${link(`https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(url)}`, "X")}
                ${link(`https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`, "Facebook")}
                ${link(`https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}`, "LinkedIn")}
                <a href="mailto:?subject=${enc(text)}&body=${enc(url)}">Email</a>
                <button type="button" data-copy-link data-url="${url}">Copy link</button>
                <button type="button" data-native-share data-url="${url}" data-title="${esc(text)}" hidden>Share&hellip;</button>
            </div>`;
}

function productPage(p) {
    const root = "../../";
    const url = `${SITE}/packages/${p.slug}/`;
    const title = `${p.name}: website package from ${usdText(p.price_usd)} | ${site.brand}`;
    const description = `${p.tagline} ${p.description}`.slice(0, 300);
    const seller = { "@type": "Organization", name: site.brand, url: SITE + "/" };
    const offers = [{
        "@type": "Offer", url, price: money2(p.price_usd), priceCurrency: "USD",
        availability: "https://schema.org/InStock", itemCondition: "https://schema.org/NewCondition",
        ineligibleRegion: { "@type": "Country", name: "IN" }, seller,
    }];
    if (p.price_inr != null) {
        offers.push({
            "@type": "Offer", url, price: money2(p.price_inr), priceCurrency: "INR",
            availability: "https://schema.org/InStock", itemCondition: "https://schema.org/NewCondition",
            eligibleRegion: { "@type": "Country", name: "IN" }, seller,
        });
    }
    const ld = [
        {
            "@context": "https://schema.org", "@type": "Product", name: p.name, description: p.description,
            sku: p.slug, category: "Web design and development", image: [OG], url,
            brand: { "@type": "Brand", name: site.brand }, offers,
        },
        { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: SITE + "/" },
            { "@type": "ListItem", position: 2, name: "Packages", item: `${SITE}/packages/` },
            { "@type": "ListItem", position: 3, name: p.name, item: url } ] },
    ];
    const inrAttr = p.price_inr != null ? ` data-inr="${money2(p.price_inr)}"` : "";
    return head({ root, title, description, path: `packages/${p.slug}/`, ogType: "website", ld }) + `
<main id="main">
    <div class="wrap">
        <nav class="crumbs" aria-label="Breadcrumb"><a href="${root}index.html">Home</a> / <a href="${root}packages/">Packages</a> / <span aria-current="page">${esc(p.name)}</span></nav>
        <div class="product">
            <article data-slug="${p.slug}">
                <h1>${esc(p.name)}</h1>
                <p class="desc">${esc(p.tagline)}</p>
                <p class="product-price"><span data-usd="${money2(p.price_usd)}"${inrAttr}>${usdText(p.price_usd)}</span></p>
                <p class="small muted">One-time price${p.delivery_days ? `, delivered in about ${p.delivery_days} days after we agree the plan` : ""}.</p>
                <p class="rate-note" data-rate-note></p>
                <p class="desc">${esc(p.description)}</p>
                <h2>What is included</h2>
                <ul class="ticks">
${p.features.map((f) => `                    <li>${esc(f)}</li>`).join("\n")}
                </ul>
                <h2>Share this package</h2>
                ${shareLinks(p, url)}
                <p class="ask">Questions before you order? <a href="${root}index.html?package=${p.slug}#contact">Send an enquiry</a><span data-show-for="IN"> or <a href="#" data-wa data-wa-text="Hi Suraj Web, I have a question about the ${esc(p.name)} package.">message us on WhatsApp</a></span>.</p>
            </article>

            <aside class="checkout-card" aria-labelledby="coTitle">
                <h2 id="coTitle">Order this package</h2>
                <form id="coForm" class="form" data-slug="${p.slug}" data-name="${esc(p.name)}" data-price-usd="${money2(p.price_usd)}"${p.price_inr != null ? ` data-price-inr="${money2(p.price_inr)}"` : ""}>
                    <div class="hp" aria-hidden="true"><label>Website <input type="text" id="coWebsite" tabindex="-1" autocomplete="off"></label></div>
                    <div>
                        <label for="coName">Your name</label>
                        <input type="text" id="coName" required maxlength="100" autocomplete="name">
                    </div>
                    <div>
                        <label for="coEmail">Email</label>
                        <input type="email" id="coEmail" required maxlength="254" autocomplete="email">
                    </div>
                    <div>
                        <label for="coCountry">Country</label>
                        <select id="coCountry" required autocomplete="country"></select>
                    </div>
                    <p class="charge-note" id="coChargeNote" aria-live="polite"></p>
                    <label class="check"><input type="checkbox" id="coTerms" required><span>I agree to the <a href="${root}terms.html">terms</a> and the <a href="${root}privacy.html">privacy policy</a>.</span></label>
                    <button type="submit" class="btn" id="coContinue" disabled>Continue</button>
                    <div id="paypalMount" hidden></div>
                    <p class="status" id="coStatus" aria-live="polite" data-state=""></p>
                </form>
                <div id="coResult" class="result" tabindex="-1" hidden></div>
            </aside>
        </div>
    </div>
</main>
<script src="${root}assets/checkout.js" defer></script>
` + footer(root);
}

const LEGAL_UPDATED = site.contentUpdated;
const CONTACT_LINK = (root) => `<a href="${root}index.html#contact">contact form</a>`;

function privacyPage() {
    const root = "";
    const title = `Privacy policy | ${site.brand}`;
    const description = `How ${site.brand} collects, uses and protects personal data from visitors and customers in India and worldwide.`;
    return head({ root, title, description, path: "privacy.html" }) + `
<main id="main">
    <div class="page-head"><div class="wrap"><h1>Privacy policy</h1><p class="lead">What we collect, why, and the choices you have.</p></div></div>
    <div class="wrap">
        <div class="prose">
            <p class="updated">Last updated ${LEGAL_UPDATED}</p>

            <h2>Who we are</h2>
            <p>${esc(site.brand)} is a web design and development business run by Suraj from India. We are responsible for the personal data described here. To ask anything about your data, use the ${CONTACT_LINK(root)}.</p>

            <h2>What we collect and why</h2>
            <ul>
                <li><strong>Enquiries</strong> (contact form): your name, email, subject, message, country and optional phone number, so we can reply. If you choose a package, we also store which one.</li>
                <li><strong>Orders</strong> (checkout): your name, email, country, the package, the amount and currency, and a payment reference. We use this to deliver your order and keep accounting records.</li>
                <li><strong>Newsletter</strong>: your email, country, the exact wording you agreed to and when you agreed, so we can show we had your consent. We use it only to send the newsletter.</li>
                <li><strong>Visit counter</strong>: we record only that a visit happened on a given date. No name, IP address or cookie is stored for this.</li>
                <li><strong>Country and currency choice</strong>: saved in your browser (local storage) so the site remembers it. It is not sent to us.</li>
            </ul>

            <h2>Payments</h2>
            <p>Payments from outside India are made through PayPal. Card and bank details are entered on PayPal and are never seen or stored by us. We receive a confirmation, the amount and a transaction reference. PayPal handles your data under its own privacy policy. Customers in India arrange payment with us directly by UPI or bank transfer.</p>

            <h2>Analytics and cookies</h2>
            <p>The site does not set analytics cookies unless you accept them in the banner. If you accept, we use Google Analytics to count visits and see which pages are useful. We turn off advertising features and Google signals. You can change your choice at any time with the &ldquo;Privacy choices&rdquo; link in the footer. Fonts are served from this site, not from Google.</p>

            <h2>Where your data is stored</h2>
            <p>Our database is hosted by Supabase in the Asia-Pacific region (Tokyo). If you are outside India or Japan, your data is transferred there when you submit a form. Access is limited to the site owner, and the database blocks the public from reading other people's data.</p>

            <h2>How long we keep it</h2>
            <ul>
                <li>Enquiries: while we are in contact with you, and then only as long as there is a reason to keep them. Ask us to delete yours at any time.</li>
                <li>Orders and payment references: as long as needed for accounting and tax records.</li>
                <li>Newsletter: until you unsubscribe. Unsubscribed addresses are kept only to make sure we do not email you again.</li>
            </ul>

            <h2>Your rights</h2>
            <p>Depending on where you live (for example under the GDPR in the EU and UK, or India's Digital Personal Data Protection Act), you can ask to see, correct, export or delete your data, and to withdraw consent at any time. Use the ${CONTACT_LINK(root)} and we will respond. You can also complain to your local data protection authority.</p>

            <h2>Changes</h2>
            <p>If this policy changes, the date above changes with it.</p>
        </div>
    </div>
</main>
` + footer(root);
}

function termsPage() {
    const root = "";
    const title = `Terms of service | ${site.brand}`;
    const description = `Terms for ordering website packages from ${site.brand}: scope, prices and currencies, payment, delivery and cancellations.`;
    return head({ root, title, description, path: "terms.html" }) + `
<main id="main">
    <div class="page-head"><div class="wrap"><h1>Terms of service</h1><p class="lead">The plain terms for ordering a website package.</p></div></div>
    <div class="wrap">
        <div class="prose">
            <p class="updated">Last updated ${LEGAL_UPDATED}</p>

            <h2>What you are buying</h2>
            <p>Each package page lists what is included. Before work starts we agree the pages, features and price in writing, and that agreement is what we build to. Anything outside it is quoted separately.</p>

            <h2>Prices and currencies</h2>
            <p>Customers in India pay in Indian rupees (INR) by UPI or bank transfer. Customers in other countries pay in US dollars (USD) through PayPal. Amounts shown in another currency, and marked with &ldquo;&asymp;&rdquo;, are for reference only and are converted from the USD price using a published exchange rate. The amount you pay is the one shown at checkout. Your bank or PayPal may apply its own conversion and fees. If any tax applies to your order, we will tell you before you pay.</p>

            <h2>Ordering and payment</h2>
            <p>An online order from outside India is confirmed once PayPal confirms the payment. An order request from India is not a payment: it reserves a place, and the order is confirmed when we agree the plan and receive your transfer. Online checkout is not available in every country.</p>

            <h2>Delivery times</h2>
            <p>Delivery times on package pages are estimates that start once we have the plan and everything we need from you, such as text and images. Delays on your side move the date.</p>

            <h2>Your content</h2>
            <p>You must have the right to use the text, images and logos you give us. You keep ownership of your content.</p>

            <h2>Cancellations and refunds</h2>
            <p>Tell us as soon as you want to cancel. Whether a refund applies depends on how much work has been done, and we will agree it with you in writing. Payment disputes opened with PayPal follow PayPal's own process.</p>

            <h2>Contact</h2>
            <p>Questions about these terms? Use the ${CONTACT_LINK(root)}.</p>
        </div>
    </div>
</main>
` + footer(root);
}

function unsubscribePage() {
    const root = "";
    const title = `Unsubscribe | ${site.brand}`;
    const description = `Unsubscribe from the ${site.brand} newsletter.`;
    return head({ root, title, description, path: "unsubscribe.html", noindex: true }) + `
<main id="main">
    <div class="page-head"><div class="wrap"><h1>Unsubscribe</h1></div></div>
    <div class="wrap">
        <div class="prose">
            <p id="unsubMsg" class="status" aria-live="polite">Checking your link...</p>
            <p><a href="${root}index.html">Back to the home page</a></p>
        </div>
    </div>
</main>
<script>
document.addEventListener("DOMContentLoaded", function () {
    var msg = document.getElementById("unsubMsg");
    var token = new URLSearchParams(window.location.search).get("token") || "";
    var C = window.SW_CONFIG || {};
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) {
        msg.textContent = "This unsubscribe link is not valid. Use the link from the email we sent you, or contact us and we will remove you.";
        msg.setAttribute("data-state", "error");
        return;
    }
    fetch(C.SUPABASE_URL + "/rest/v1/rpc/unsubscribe_newsletter", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: C.SUPABASE_KEY },
        body: JSON.stringify({ p_token: token })
    }).then(function (r) { if (!r.ok) throw new Error("status " + r.status); return r.json(); })
      .then(function (ok) {
        msg.textContent = ok ? "You are unsubscribed. You will not receive further newsletters." : "We could not find that subscription. It may already be removed.";
        msg.setAttribute("data-state", ok ? "ok" : "error");
      })
      .catch(function () {
        msg.textContent = "Something went wrong. Please try again later or contact us.";
        msg.setAttribute("data-state", "error");
      });
});
</script>
` + footer(root);
}

/* ───────── index.html marked sections ───────── */

function replaceBetween(src, name, inner) {
    const re = new RegExp(`(<!-- ${name}:start -->)[\\s\\S]*?(<!-- ${name}:end -->)`);
    if (!re.test(src)) throw new Error(`index.html is missing the <!-- ${name}:start --> / <!-- ${name}:end --> markers`);
    return src.replace(re, (_, a, b) => `${a}\n${inner}\n${b}`);
}

async function updateIndex() {
    const file = path.join(ROOT, "index.html");
    let html = await readFile(file, "utf8");
    const title = "Suraj Web | Websites for businesses in India and worldwide";
    const description = "Suraj Web builds fast, mobile-friendly websites for shops, services, schools and growing brands. Fixed-price packages in INR and USD, from a simple business page to a full online store.";

    const seo = `    ${seoBlock({ url: SITE + "/", title, description })}
    ${jsonLd(orgLd)}
    ${jsonLd({ "@context": "https://schema.org", "@type": "WebSite", name: site.brand, url: SITE + "/", inLanguage: "en" })}`;
    html = replaceBetween(html, "seo", seo);

    const section = `<section id="packages" class="band band-white band-packages">
    <div class="wrap">
        <div class="section-head">
            <h2>Website packages</h2>
            <p>Fixed prices, in rupees for India and dollars for everyone else. Choose your country at the top of the page.</p>
        </div>
        <div class="pkg-grid">
            ${packages.map((p) => packageCard(p, "")).join("\n            ")}
        </div>
        <p class="rate-note" data-rate-note></p>
        <p class="more"><a href="packages/">Compare all packages</a></p>
    </div>
</section>`;
    html = replaceBetween(html, "packages", section);
    html = replaceBetween(html, "newsletter", `        ${newsletterBlock("")}`);
    await writeFile(file, html);
    console.log("updated index.html");
}

/* ───────── run ───────── */

const configJs = `/* Generated by tools/build.mjs from site.config.json. Contains only public values. */
window.SW_CONFIG = ${JSON.stringify({
    BRAND: site.brand,
    SITE_URL: SITE,
    SUPABASE_URL: site.supabaseUrl,
    SUPABASE_KEY: site.supabaseKey,
    CHECKOUT_URL: site.checkoutUrl,
    WHATSAPP_NUMBER: site.whatsappNumber,
    GA_ID: site.gaId || "",
}, null, 4)};
`;

await write("assets/config.js", configJs);
await write("packages/index.html", packagesIndexPage());
for (const p of packages) await write(`packages/${p.slug}/index.html`, productPage(p));
await write("privacy.html", privacyPage());
await write("terms.html", termsPage());
await write("unsubscribe.html", unsubscribePage());
await updateIndex();

const urls = ["", "packages/", ...packages.map((p) => `packages/${p.slug}/`), "privacy.html", "terms.html"];
await write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `    <url><loc>${SITE}/${u}</loc><lastmod>${site.contentUpdated}</lastmod></url>`).join("\n")}
</urlset>
`);
await write("robots.txt", `User-agent: *
Allow: /
Disallow: /admin.html
Disallow: /dashboard.html
Disallow: /unsubscribe.html

Sitemap: ${SITE}/sitemap.xml
`);
