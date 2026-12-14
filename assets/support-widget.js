/*!
 * Suraj Web Studio - AI Customer Support Widget (24/7)
 * Usage: <script src="support-widget.js" data-endpoint="https://YOUR-PROJECT.supabase.co/functions/v1/support-chat" defer></script>
 * Optional: data-name="Suraj Support" data-color="#6366f1" data-greeting="..."
 */
(function () {
  "use strict";
  var script = document.currentScript;
  var cfg = {
    endpoint: script.getAttribute("data-endpoint"),
    name: script.getAttribute("data-name") || "Suraj Support",
    color: script.getAttribute("data-color") || "#6366f1",
    bottom: parseInt(script.getAttribute("data-bottom") || "20", 10),
    greeting:
      script.getAttribute("data-greeting") ||
      "Hi! 👋 I'm the AI support assistant for Suraj Web, available 24/7. How can I help? You can write in English, Hindi or Hinglish.",
  };
  if (!cfg.endpoint) { console.error("support-widget: data-endpoint missing"); return; }

  var KEY = "sws_support_session", HIST = "sws_support_history";
  function safe(fn, d) { try { return fn(); } catch (e) { return d; } }
  var sessionId = safe(function () { return localStorage.getItem(KEY); }, null);
  if (!sessionId) {
    sessionId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    safe(function () { localStorage.setItem(KEY, sessionId); });
  }
  var history = safe(function () { return JSON.parse(localStorage.getItem(HIST) || "[]"); }, []);
  var busy = false;

  var css = ""
    + ".sws-btn{position:fixed;right:20px;bottom:" + cfg.bottom + "px;width:60px;height:60px;border-radius:50%;border:0;background:" + cfg.color + ";color:#fff;font-size:26px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.3);z-index:99998}"
    + ".sws-panel{position:fixed;right:20px;bottom:" + (cfg.bottom + 72) + "px;width:370px;max-width:calc(100vw - 24px);height:540px;max-height:calc(100vh - " + (cfg.bottom + 90) + "px);background:#fff;color:#111;border-radius:16px;box-shadow:0 16px 48px rgba(0,0,0,.3);display:none;flex-direction:column;overflow:hidden;z-index:99999;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}"
    + ".sws-panel.open{display:flex}"
    + ".sws-head{background:" + cfg.color + ";color:#fff;padding:14px 16px;display:flex;justify-content:space-between;align-items:center}"
    + ".sws-head b{font-size:15px}.sws-head small{display:block;opacity:.85;font-size:12px}"
    + ".sws-x{background:none;border:0;color:#fff;font-size:20px;cursor:pointer}"
    + ".sws-msgs{flex:1;overflow-y:auto;padding:14px;background:#f5f6fa;display:flex;flex-direction:column;gap:8px}"
    + ".sws-m{max-width:85%;padding:9px 12px;border-radius:14px;white-space:pre-wrap;word-wrap:break-word}"
    + ".sws-m.bot{background:#fff;border:1px solid #e5e7eb;align-self:flex-start;border-bottom-left-radius:4px}"
    + ".sws-m.user{background:" + cfg.color + ";color:#fff;align-self:flex-end;border-bottom-right-radius:4px}"
    + ".sws-typing{opacity:.6;font-style:italic}"
    + ".sws-foot{display:flex;gap:8px;padding:10px;border-top:1px solid #e5e7eb;background:#fff}"
    + ".sws-foot input{flex:1;border:1px solid #d1d5db;border-radius:10px;padding:10px;font:inherit;outline:none}"
    + ".sws-foot button{background:" + cfg.color + ";color:#fff;border:0;border-radius:10px;padding:0 14px;cursor:pointer;font:inherit}"
    + ".sws-foot button:disabled{opacity:.5;cursor:not-allowed}"
    + ".sws-human{font-size:12px;text-align:center;padding:6px;background:#fff;border-top:1px solid #f0f0f0}"
    + ".sws-human a{color:" + cfg.color + ";cursor:pointer;text-decoration:underline}"
    + ".sws-form{display:flex;flex-direction:column;gap:6px;align-self:stretch;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:10px}"
    + ".sws-form input,.sws-form textarea{border:1px solid #d1d5db;border-radius:8px;padding:8px;font:inherit}"
    + ".sws-form button{background:" + cfg.color + ";color:#fff;border:0;border-radius:8px;padding:8px;cursor:pointer}"
    + "@media(prefers-color-scheme:dark){.sws-panel{background:#1f2230;color:#eee}.sws-msgs{background:#171926}.sws-m.bot{background:#262a3b;border-color:#343950;color:#eee}.sws-foot,.sws-human,.sws-form{background:#1f2230;border-color:#343950}.sws-foot input,.sws-form input,.sws-form textarea{background:#171926;color:#eee;border-color:#343950}}";
  var st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);

  var btn = el("button", "sws-btn", "💬"); btn.setAttribute("aria-label", "Open support chat");
  var panel = el("div", "sws-panel");
  panel.innerHTML =
    '<div class="sws-head"><div><b></b><small>● Online 24/7 · AI assistant</small></div><button class="sws-x" aria-label="Close">×</button></div>' +
    '<div class="sws-msgs" aria-live="polite"></div>' +
    '<div class="sws-human">Need a person? <a>Talk to a human</a></div>' +
    '<form class="sws-foot"><input type="text" maxlength="1000" placeholder="Type your question..." aria-label="Message"><button type="submit">Send</button></form>';
  panel.querySelector(".sws-head b").textContent = cfg.name;
  document.body.appendChild(btn); document.body.appendChild(panel);

  var msgs = panel.querySelector(".sws-msgs"),
      form = panel.querySelector(".sws-foot"),
      input = form.querySelector("input"),
      send = form.querySelector("button");

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function add(role, text, extra) {
    var m = el("div", "sws-m " + (role === "user" ? "user" : "bot") + (extra ? " " + extra : ""), text); // textContent => XSS safe
    msgs.appendChild(m); msgs.scrollTop = msgs.scrollHeight; return m;
  }
  function save() { safe(function () { localStorage.setItem(HIST, JSON.stringify(history.slice(-30))); }); }

  if (history.length) history.forEach(function (h) { add(h.role, h.content); });
  else add("assistant", cfg.greeting);

  btn.onclick = function () { panel.classList.toggle("open"); if (panel.classList.contains("open")) input.focus(); };
  panel.querySelector(".sws-x").onclick = function () { panel.classList.remove("open"); };

  function post(body) {
    return fetch(cfg.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  }

  form.onsubmit = function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text || busy) return;
    input.value = ""; busy = true; send.disabled = true;
    add("user", text); history.push({ role: "user", content: text }); save();
    var typing = add("assistant", "Typing...", "sws-typing");
    post({ action: "chat", session_id: sessionId, messages: history.slice(-12) })
      .then(function (d) {
        typing.remove();
        var reply = d.reply || "Sorry, something went wrong. Please try again.";
        add("assistant", reply); history.push({ role: "assistant", content: reply }); save();
      })
      .catch(function () { typing.remove(); add("assistant", "Connection problem. Please try again shortly or use 'Talk to a human'."); })
      .then(function () { busy = false; send.disabled = false; input.focus(); });
  };

  panel.querySelector(".sws-human a").onclick = function () {
    if (msgs.querySelector(".sws-form")) return;
    var f = el("div", "sws-form");
    f.innerHTML = '<b>Our team will contact you</b><input name="name" placeholder="Your name" maxlength="100"><input name="email" type="email" placeholder="Email" maxlength="200" required><textarea name="message" rows="3" placeholder="How can we help?" maxlength="1000"></textarea><button type="button">Submit</button>';
    f.querySelector("button").onclick = function () {
      var v = function (n) { return f.querySelector("[name=" + n + "]").value.trim(); };
      if (!/^\S+@\S+\.\S+$/.test(v("email"))) { alert("Please enter a valid email"); return; }
      post({ action: "handoff", session_id: sessionId, name: v("name"), email: v("email"), message: v("message") })
        .then(function () { f.remove(); add("assistant", "Thank you! Our team has your request and will reply by email soon. ✅"); })
        .catch(function () { add("assistant", "Could not send your request. Please try again."); });
    };
    msgs.appendChild(f); msgs.scrollTop = msgs.scrollHeight;
  };
})();
