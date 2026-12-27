interface Context {
  request: Request;
  waitUntil?: (promise: Promise<unknown>) => void;
}

/**
 * YouTube search for songs that are not in the Aura library.
 *
 * The browser asks this Function first (`/api/ytsearch?q=...`). It proxies the
 * Piped search API, keeps only the fields the app reads (video id, title,
 * artist, duration, thumbnail) and caches the normalized list at the edge for
 * ten minutes. When the Function is not mounted (local `vite` dev), the client
 * calls the same Piped endpoint directly.
 */

const PIPED_SEARCH = 'https://api.piped.private.coffee/search';
const SEARCH_TTL_SECONDS = 600;
const MAX_RESULTS = 20;

function formatSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60), rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

function normalize(items: any[]): any[] {
  const seen = new Set<string>();
  const results: any[] = [];
  for (const item of items) {
    if (!item || item.isShort) continue;
    const urlMatch = /[?&]v=([A-Za-z0-9_-]{11})/.exec(String(item.url || ''));
    const videoId = String(urlMatch?.[1] || '');
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || seen.has(videoId)) continue;
    seen.add(videoId);
    const seconds = Number(item.duration) || 0;
    const artist = String(item.uploaderName || item.uploader || 'YouTube').replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube';
    results.push({
      videoId,
      title: String(item.title || 'YouTube video').trim(),
      artist,
      durationSeconds: seconds,
      duration: seconds > 0 ? formatSeconds(seconds) : '',
      thumbnail: String(item.thumbnail || `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`),
    });
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

const json = (body: unknown, status = 200, cache = 'no-store') => Response.json(body, {
  status,
  headers: { 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' },
});

export const onRequestGet = async ({ request, waitUntil }: Context): Promise<Response> => {
  const query = (new URL(request.url).searchParams.get('q') || '').trim().slice(0, 120);
  if (query.length < 2) return json({ v: 1, query, results: [] }, 200, 'public, max-age=60');

  const cacheKey = new URL(request.url).origin + `/api/ytsearch?q=${encodeURIComponent(query.toLocaleLowerCase())}`;
  const cache = (globalThis as any).caches?.default as Cache | undefined;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set('X-YT-Search-Cache', 'hit');
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  try {
    const upstream = await fetch(`${PIPED_SEARCH}?q=${encodeURIComponent(query)}&filter=videos`, {
      headers: { Accept: 'application/json', 'User-Agent': 'AuraMusic/1.0' },
    });
    if (!upstream.ok) throw new Error(`search failed (HTTP ${upstream.status})`);
    const data = await upstream.json();
    const items = Array.isArray(data?.items) ? data.items : Array.isArray(data?.results) ? data.results : [];
    const results = normalize(items);
    const response = new Response(JSON.stringify({ v: 1, query, results }), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${SEARCH_TTL_SECONDS}, stale-while-revalidate=600`,
        'X-Content-Type-Options': 'nosniff',
        'X-YT-Search-Cache': 'miss',
      },
    });
    if (cache) {
      const cached = response.clone();
      const store = () => cache.put(cacheKey, cached).catch(() => {});
      if (waitUntil) waitUntil(store()); else await store();
    }
    return response;
  } catch {
    return json({ v: 1, error: 'search unavailable' }, 503);
  }
};
