// Cloudflare Worker: keeps the Brave API key secret, forces strict safe search, and proxies
// image bytes with CORS so the app can crop them on a canvas.
const MAX_BYTES = 15 * 1024 * 1024;

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin');
    const allow = env.ALLOWED_ORIGIN || '*';
    const cors = { 'Access-Control-Allow-Origin': allow, 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'Access-Control-Allow-Methods': 'GET' } });
    if (origin && allow !== '*' && origin !== allow) return new Response('forbidden', { status: 403 });

    const url = new URL(req.url);
    if (url.pathname === '/search') return search(url, env, cors);
    if (url.pathname === '/img') return image(url, cors);
    return new Response('not found', { status: 404, headers: cors });
  }
};

async function search(url, env, cors) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
  if (!q) return json({ results: [] }, 200, cors);
  const api = new URL('https://api.search.brave.com/res/v1/images/search');
  api.search = new URLSearchParams({ q, count: '100', safesearch: 'strict', spellcheck: '1' });
  const r = await fetch(api, { headers: { 'Accept': 'application/json', 'X-Subscription-Token': env.BRAVE_API_KEY } });
  if (!r.ok) return json({ error: r.status }, r.status === 429 ? 429 : 502, cors);
  const d = await r.json();
  const results = (d.results || []).map(x => {
    const p = x.properties || {}, t = x.thumbnail || {};
    const ok = p.width && p.height;
    return { src: p.url || t.src, thumb: t.src, w: ok ? p.width : t.width, h: ok ? p.height : t.height };
  }).filter(x => x.src && x.src.startsWith('https://'));
  return json({ results }, 200, { ...cors, 'Cache-Control': 'public, max-age=300' });
}

async function image(url, cors) {
  let u;
  try { u = new URL(url.searchParams.get('u')); } catch { return new Response('bad url', { status: 400, headers: cors }); }
  const host = u.hostname;
  if (u.protocol !== 'https:' || host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':') || host.endsWith('.internal') || host.endsWith('.local'))
    return new Response('blocked', { status: 400, headers: cors });
  const r = await fetch(u, { headers: { 'Accept': 'image/*', 'User-Agent': 'Mozilla/5.0 MIMI' }, signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!r || !r.ok) return new Response('upstream', { status: 502, headers: cors });
  const type = (r.headers.get('Content-Type') || '').toLowerCase();
  const len = +r.headers.get('Content-Length') || 0;
  if (!type.startsWith('image/') || type.includes('svg') || len > MAX_BYTES) return new Response('not allowed', { status: 415, headers: cors });
  return new Response(r.body, { headers: { ...cors, 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' } });
}

const json = (o, s, h) => new Response(JSON.stringify(o), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
