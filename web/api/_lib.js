// Shared helpers for the Vercel functions. Files starting with "_" are not routes.

export function supabase() {
  const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  const headers = { apikey: key };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`; // legacy anon JWT
  return { url, headers };
}

export async function rest(path) {
  const sb = supabase();
  if (!sb) {
    const err = new Error("Supabase is not configured");
    err.status = 503;
    throw err;
  }
  const r = await fetch(`${sb.url}/rest/v1/${path}`, { headers: sb.headers });
  if (!r.ok) {
    const err = new Error(`Supabase returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
    err.status = 502;
    throw err;
  }
  return r.json();
}

export function cache(res, seconds = 60) {
  // Served from Vercel's CDN; refreshed in the background so pages stay fast.
  res.setHeader("Cache-Control", `public, s-maxage=${seconds}, stale-while-revalidate=600`);
}

export function fail(res, err) {
  res.status(err.status || 500).json({ error: err.message });
}
