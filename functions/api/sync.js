export async function onRequest(context) {
  const { request, env } = context;

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(request.url);
  const syncCode = url.searchParams.get("code");
  const photoId = url.searchParams.get("photo"); // if set, read/write single photo

  if (!syncCode) {
    return new Response(JSON.stringify({ error: "No sync code" }), {
      status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }

  // ── Single photo read ──
  if (request.method === "GET" && photoId) {
    try {
      const data = await env.ARTLOG_KV.get(`photo:${syncCode}:${photoId}`);
      return new Response(JSON.stringify(data || null), {
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    } catch {
      return new Response("null", { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
  }

  // ── Entries read (no photos) ──
  if (request.method === "GET") {
    try {
      const data = await env.ARTLOG_KV.get(`entries:${syncCode}`);
      return new Response(data || "[]", {
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    } catch {
      return new Response("[]", { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
  }

  // ── Save: entries + photos separately ──
  if (request.method === "POST") {
    try {
      const entries = await request.json();

      // Strip photos from entries, save each photo separately
      const entriesWithoutPhotos = await Promise.all(entries.map(async (entry) => {
        if (entry.photo) {
          await env.ARTLOG_KV.put(`photo:${syncCode}:${entry.id}`, entry.photo);
        }
        const { photo, ...rest } = entry;
        return rest;
      }));

      await env.ARTLOG_KV.put(`entries:${syncCode}`, JSON.stringify(entriesWithoutPhotos));

      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }
  }

  return new Response("Method not allowed", { status: 405, headers: corsHeaders });
}
