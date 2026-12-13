// Suraj Web: notify-new-message edge function.
//
// Called by a database trigger (pg_net) right after a visitor sends a contact
// message. It emails the site owner a short alert with a link to the dashboard.
//
// Safety: the request carries only a message id. The content always comes from the
// database, and a message is announced at most once (messages.notified_at), so
// calling this URL by hand cannot spam the owner or send attacker-chosen text.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   RESEND_API_KEY        same key as send-reply
//   REPLY_FROM            same verified sender as send-reply
//   ADMIN_NOTIFY_EMAIL    where the alert should go (your own inbox)
//   DASHBOARD_URL         optional, link shown in the email

import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let messageId = 0;
  try {
    const input = await req.json();
    messageId = Number(input?.message_id);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  if (!Number.isInteger(messageId) || messageId <= 0) {
    return new Response("message_id is required", { status: 400 });
  }

  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("REPLY_FROM");
  const to = Deno.env.get("ADMIN_NOTIFY_EMAIL");
  if (!apiKey || !from || !to) {
    return new Response("Email notifications are not configured", { status: 503 });
  }

  // Claim the message first: only one caller can flip notified_at from null.
  const { data: msg, error } = await db
    .from("messages")
    .update({ notified_at: new Date().toISOString() })
    .eq("id", messageId)
    .is("notified_at", null)
    .select("id,name,email,subject,message")
    .maybeSingle();
  if (error) return new Response("Database error", { status: 500 });
  if (!msg) return new Response("Already notified or not found", { status: 200 });

  const dashboard = Deno.env.get("DASHBOARD_URL") ??
    "https://surajathya63-droid.github.io/suraj-web/dashboard.html";
  const preview = msg.message.length > 600 ? msg.message.slice(0, 600) + "..." : msg.message;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [to],
      reply_to: msg.email,
      subject: oneLine(`New message: ${msg.subject}`).slice(0, 200),
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111">
<p><b>${escapeHtml(msg.name)}</b> (${escapeHtml(msg.email)}) sent you a message:</p>
<p style="white-space:pre-wrap;border-left:3px solid #00a8cc;padding-left:12px">${escapeHtml(preview)}</p>
<p><a href="${escapeHtml(dashboard)}">Open dashboard to reply</a></p>
</div>`,
      text: `${msg.name} (${msg.email}) sent you a message:\n\n${preview}\n\nReply from the dashboard: ${dashboard}`,
    }),
  });

  if (!res.ok) {
    // Let a later retry announce it again.
    await db.from("messages").update({ notified_at: null }).eq("id", messageId);
    return new Response("Email provider error", { status: 502 });
  }
  return new Response("ok", { status: 200 });
});
