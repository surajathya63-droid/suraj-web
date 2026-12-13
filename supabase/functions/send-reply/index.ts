// Suraj Web: send-reply edge function.
//
//   POST { message_id: number, body: string }  (Authorization: Bearer <admin session token>)
//
// Only the admin can call this. It sends the reply by email to the visitor who wrote
// the contact message, then records it in message_replies and marks the message
// as read/replied. Nothing is simulated: if email is not configured it returns 503.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   RESEND_API_KEY     API key from resend.com
//   REPLY_FROM         verified sender, e.g. "Suraj Web <hello@yourdomain.com>"
//   REPLY_TO           optional, address that receives the customer's answer
//   ADMIN_UID          optional override of the admin user id
//   ALLOWED_ORIGINS    optional, comma separated

import { createClient } from "npm:@supabase/supabase-js@2";

const DEFAULT_ADMIN_UID = "9f6bbfe8-2951-4344-b4b0-b590709e166c";
const DEFAULT_ORIGINS = [
  "https://surajathya63-droid.github.io",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
];

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

function allowedOrigins(): string[] {
  const v = Deno.env.get("ALLOWED_ORIGINS");
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
}

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const ok = allowedOrigins().includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowedOrigins()[0],
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(req: Request, status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json" },
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Strip CR/LF so a subject can never inject extra email headers.
function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return json(req, 405, { error: "Method not allowed" });

  // 1. Only the admin may send replies.
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json(req, 401, { error: "Login required" });
  const { data: userData, error: userErr } = await db.auth.getUser(token);
  const adminUid = Deno.env.get("ADMIN_UID") ?? DEFAULT_ADMIN_UID;
  if (userErr || !userData.user || userData.user.id !== adminUid) {
    return json(req, 403, { error: "Not allowed" });
  }

  // 2. Validate input.
  let input: { message_id?: unknown; body?: unknown };
  try {
    input = await req.json();
  } catch {
    return json(req, 400, { error: "Invalid JSON" });
  }
  const messageId = Number(input.message_id);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!Number.isInteger(messageId) || messageId <= 0) {
    return json(req, 400, { error: "message_id is required" });
  }
  if (body.length < 1 || body.length > 5000) {
    return json(req, 400, { error: "Reply must be 1 to 5000 characters" });
  }

  // 3. The recipient always comes from the stored message, never from the request.
  const { data: msg, error: msgErr } = await db
    .from("messages")
    .select("id,name,email,subject,message,created_at")
    .eq("id", messageId)
    .maybeSingle();
  if (msgErr) return json(req, 500, { error: "Could not read the message" });
  if (!msg) return json(req, 404, { error: "Message not found" });

  // 4. Email must be configured, otherwise say so honestly.
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("REPLY_FROM");
  if (!apiKey || !from) {
    return json(req, 503, {
      error: "Email is not set up yet. Add RESEND_API_KEY and REPLY_FROM in Supabase Edge Function secrets.",
    });
  }

  const subject = oneLine(`Re: ${msg.subject}`).slice(0, 200);
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111">
<p>Hi ${escapeHtml(msg.name)},</p>
<div style="white-space:pre-wrap">${escapeHtml(body)}</div>
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0">
<p style="color:#666;font-size:13px">Your message:<br>
<span style="white-space:pre-wrap">${escapeHtml(msg.message)}</span></p>
</div>`;
  const replyTo = Deno.env.get("REPLY_TO");

  let providerId: string | null = null;
  let sendError: string | null = null;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [msg.email],
        subject,
        html,
        text: `Hi ${msg.name},\n\n${body}\n\n---\nYour message:\n${msg.message}`,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) sendError = String(out?.message ?? `Email provider returned ${res.status}`).slice(0, 500);
    else providerId = out?.id ?? null;
  } catch (e) {
    sendError = `Could not reach email provider: ${(e as Error).message}`.slice(0, 500);
  }

  // 5. Record the attempt either way, so the admin can see failures too.
  const { data: saved } = await db
    .from("message_replies")
    .insert({
      message_id: messageId,
      body,
      status: sendError ? "failed" : "sent",
      error: sendError,
      provider_id: providerId,
    })
    .select("id,created_at,status")
    .single();

  if (sendError) return json(req, 502, { error: sendError });

  await db.from("messages")
    .update({ is_read: true, replied_at: new Date().toISOString() })
    .eq("id", messageId);

  return json(req, 200, { ok: true, reply: saved });
});
