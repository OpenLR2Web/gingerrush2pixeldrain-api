const MD5 = /^[a-f0-9]{32}$/i;
const ROUTE = /^\/download\/package\/([a-f0-9]{32})$/i;
const PIXELDRAIN = /^https:\/\/(?:www\.)?pixeldrain\.com\/(?:u|api\/file)\/[A-Za-z0-9_-]{1,64}(?![\s\S])/;
const LIMIT = 128 * 1024;

async function readJson(response) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') ||
      Number(response.headers.get('content-length')) > LIMIT || !response.body) {
    throw new Error('Invalid metadata response');
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(LIMIT);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > LIMIT) throw new Error('Oversized metadata');
      bytes.set(value, length);
      length += value.length;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
  } finally {
    await reader.cancel();
  }
}

function isAllowed(origin, env) {
  if (!origin) return false;
  return String(env.ALLOWED_ORIGINS || '').split(',').some(entry => {
    const value = entry.trim();
    return value.startsWith('https://') && value === origin;
  });
}

function retryAfter(response) {
  const value = response.headers.get('retry-after') || '';
  return /^\d{1,10}$/.test(value) ||
    (value.length === 29 && Number.isFinite(Date.parse(value)) && new Date(value).toUTCString() === value)
    ? value : null;
}

export async function handle(request, env, fetchUpstream = fetch) {
  const origin = request.headers.get('origin');
  const allowed = isAllowed(origin, env);
  const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
  if (allowed) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Expose-Headers', 'Retry-After');
  }
  const reply = (status, body) => Response.json(body, { status, headers });
  if (!allowed) return reply(403, { error: 'origin_denied' });
  const url = new URL(request.url);
  const route = ROUTE.exec(url.pathname);
  if (!route || url.search) return reply(400, { error: 'invalid_lookup' });
  if (request.method === 'OPTIONS' && request.headers.get('access-control-request-method') === 'GET' &&
      !request.headers.has('access-control-request-headers')) {
    headers.set('Access-Control-Allow-Methods', 'GET');
    headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== 'GET') {
    headers.set('Allow', 'GET, OPTIONS');
    return reply(405, { error: 'method_denied' });
  }
  // Enable only when GingerRush permits this server-side integration.
  if (env.GINGERRUSH_AUTHORIZED !== 'true') return reply(503, { error: 'integration_disabled' });
  const md5 = route[1].toLowerCase();
  try {
    const response = await fetchUpstream('https://gingerrush.com/download/package/' + md5, {
      method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store',
      headers: { Accept: 'application/json', Origin: origin },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      const retry = retryAfter(response);
      if (retry) headers.set('Retry-After', retry);
      // Cancel the error body without exposing it or following redirects.
      if (response.body) response.body.cancel().catch(() => {});
      const status = response.status;
      if ([401, 403, 404, 429, 451, 503].includes(status)) {
        return reply(status, { error: status === 429 ? 'rate_limited' : 'upstream_unavailable' });
      }
      return reply(502, { error: 'upstream_unavailable' });
    }
    const data = await readJson(response);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return reply(502, { error: 'invalid_metadata' });
    }
    if (data.banned || data.denied || data.error ||
        ['denied', 'forbidden', 'banned', 'embed_not_allowed', 'hotlink_detected'].includes(data.status)) {
      return reply(403, { error: 'package_denied' });
    }
    if (typeof data.downloadURL !== 'string' || !PIXELDRAIN.test(data.downloadURL)) {
      return reply(502, { error: 'invalid_download_url' });
    }
    if (!Array.isArray(data.songs) || data.songs.length > 1024) {
      return reply(502, { error: 'invalid_song_list' });
    }
    const hashes = new Set(data.songs.map(song => song?.md5)
      .filter(hash => typeof hash === 'string' && hash.length === 32 && MD5.test(hash))
      .map(hash => hash.toLowerCase()));
    if (!hashes.has(md5)) return reply(404, { error: 'requested_chart_not_listed' });
    const fileName = typeof data.fileName === 'string' && /^[^/\\\x00-\x1f\x7f]{1,160}\.(?:zip|7z)$/i.test(data.fileName)
      ? data.fileName : 'gingerrush_' + md5 + '.7z';
    const fileSize = Number.isSafeInteger(data.fileSize) && data.fileSize > 0 && data.fileSize <= 256 * 1024 * 1024
      ? data.fileSize : 0;
    return reply(200, {
      banned: false, downloadURL: data.downloadURL, fileName, fileSize,
      songs: Array.from(hashes, hash => ({ md5: hash })),
    });
  } catch (error) {
    return reply(error.name === 'TimeoutError' ? 504 : 502, { error: 'metadata_lookup_failed' });
  }
}

export default { fetch: (request, env) => handle(request, env) };
