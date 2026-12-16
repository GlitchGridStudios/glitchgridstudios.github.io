// GlitchGrid · "push" Edge Function
//   GET  → { publicKey }  (the app needs this to turn push on for a device)
//   POST { id } or a Database Webhook → sends that notification to each device the person turned push on for, once.
// The key pair is made here on the first run and kept in public.push_keys, which only the
// server can read. Devices that have gone away are removed.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

// The server key: the classic service role key, or the first of the newer secret keys.
function serverKey(): string {
  const classic = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (classic) return classic;
  try { return String(Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"))[0] || ""); } catch { return ""; }
}
const sb = createClient(Deno.env.get("SUPABASE_URL")!, serverKey(), {
  auth: { persistSession: false },
});
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

let keys: { public_key: string; private_key: string } | null = null;
async function getKeys() {
  if (keys) return keys;
  let { data } = await sb.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (!data) {
    const k = webpush.generateVAPIDKeys();
    await sb.from("push_keys").upsert({ id: 1, public_key: k.publicKey, private_key: k.privateKey }, { onConflict: "id", ignoreDuplicates: true });
    ({ data } = await sb.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle());
  }
  if (!data) throw new Error("couldn't make the push keys");
  keys = data;
  webpush.setVapidDetails("mailto:joashh@glitchgridstudios.co.uk", data.public_key, data.private_key);
  return keys;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const k = await getKeys();
    if (req.method === "GET") return json({ publicKey: k.public_key });
    if (req.method !== "POST") return json({ error: "GET or POST" }, 405);

    // Called by the Database Webhook ({ record: {...} }) or directly ({ id }).
    const body = await req.json().catch(() => ({}));
    const id = body?.record?.id ?? body?.id;
    if (!id || typeof id !== "string") return json({ error: "no id" }, 400);

    // Claim it, so each notification is only ever pushed once (however often this is called).
    const { data: n, error } = await sb.from("notifications")
      .update({ pushed_at: new Date().toISOString() })
      .eq("id", id).eq("push", true).is("pushed_at", null)
      .select("id, user_id, title, body").maybeSingle();
    if (error) return json({ error: error.message }, 500);
    if (!n) return json({ skipped: true });

    const { data: subs } = await sb.from("push_subscriptions").select("endpoint, p256dh, auth").eq("user_id", n.user_id);
    const payload = JSON.stringify({ id: n.id, title: n.title, body: n.body || "", tag: n.id, url: "./?n=" + n.id });
    let sent = 0, removed = 0;
    await Promise.all((subs || []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: "high" });
        sent++;
        await sb.from("push_subscriptions").update({ last_ok: new Date().toISOString() }).eq("endpoint", s.endpoint);
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) { removed++; await sb.from("push_subscriptions").delete().eq("endpoint", s.endpoint); }
        else console.error("push failed", code, (e as { body?: string }).body || String(e));
      }
    }));
    return json({ sent, removed });
  } catch (e) {
    console.error(e);
    return json({ error: String(e) }, 500);
  }
});
