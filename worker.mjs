const MD5 = /^[a-f0-9]{32}$/i;
const ROUTE = /^\/download\/package\/([a-f0-9]{32})$/i;
const VERSION = '1.2.0';
const PIXELDRAIN_HOST = /^https:\/\/(?:www\.)?pixeldrain\.(?:com|net)(\/[^?#]*)(?![\s\S])/i;
const FILE_PATH = /^\/(?:u|api\/file)\/[A-Za-z0-9_-]{1,64}$/;
const SHARE_ID = /^[A-Za-z0-9]{8}$/;
const LIMIT = 8 * 1024 * 1024;

class MetadataError extends Error {
  constructor(code, phase, details = {}) {
    super(code);
    this.code = code;
    this.phase = phase;
    this.details = details;
  }
}

function safeErrorClass(error) {
  return ['TimeoutError', 'AbortError', 'TypeError', 'RangeError', 'SyntaxError'].includes(error?.name)
    ? error.name : 'Error';
}

function logFailure(phase, error, upstreamStatus) {
  console.warn('gingerrush_resolver_failure', JSON.stringify({
    phase,
    errorClass: safeErrorClass(error),
    upstreamStatus: Number.isInteger(upstreamStatus) ? upstreamStatus : null,
    ...(error?.details || {}),
  }));
}

function isPixeldrainLink(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\s\\\x00-\x1f\x7f]/u.test(value)) return false;
  // Read the raw path before URL normalization can remove dot segments.
  const path = PIXELDRAIN_HOST.exec(value)?.[1];
  if (!path) return false;
  if (FILE_PATH.test(path)) return true;
  const isApi = path.startsWith('/api/filesystem/');
  const isViewer = path.startsWith('/d/');
  if (!isApi && !isViewer) return false;
  const [shareId, ...segments] = path.slice(isApi ? '/api/filesystem/'.length : '/d/'.length).split('/');
  if (!SHARE_ID.test(shareId) || segments.length > 64) return false;
  if (!segments.length) return isViewer;
  return segments.every(segment => {
    if (!/^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[\da-f]{2})+$/i.test(segment)) return false;
    try {
      const decoded = decodeURIComponent(segment);
      return Boolean(decoded) && decoded !== '.' && decoded !== '..' &&
        !/[\/\\\x00-\x1f\x7f]|%[\da-f]{2}/i.test(decoded) &&
        new TextEncoder().encode(decoded).length <= 255;
    } catch {
      return false;
    }
  });
}

async function readJson(response) {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
    throw new MetadataError('metadata_content_type_invalid', 'content_type');
  }
  const headerLength = response.headers.get('content-length');
  if (headerLength && !/^\d+$/.test(headerLength)) {
    throw new MetadataError('metadata_content_length_invalid', 'content_length');
  }
  if (headerLength && Number(headerLength) > LIMIT) {
    const declaredBytes = Number(headerLength);
    throw new MetadataError('metadata_too_large', 'content_length', {
      observedBytes: Number.isSafeInteger(declaredBytes) ? Math.min(declaredBytes, LIMIT + 1) : null,
      limitBytes: LIMIT,
    });
  }
  if (!response.body) throw new MetadataError('metadata_body_missing', 'body');
  let reader;
  try { reader = response.body.getReader(); }
  catch { throw new MetadataError('metadata_stream_failed', 'stream'); }
  const chunks = [];
  let length = 0;
  let finished = false;
  try {
    while (true) {
      let item;
      try { item = await reader.read(); }
      catch { throw new MetadataError('metadata_stream_failed', 'stream'); }
      const { done, value } = item;
      if (done) { finished = true; break; }
      if (length + value.length > LIMIT) throw new MetadataError('metadata_too_large', 'body_size', {
        observedBytes: Math.min(length + value.length, LIMIT + 1), limitBytes: LIMIT,
      });
      chunks.push(value);
      length += value.length;
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)); }
    catch { throw new MetadataError('metadata_invalid_utf8', 'decode'); }
    try { return JSON.parse(text); }
    catch { throw new MetadataError('metadata_invalid_json', 'parse'); }
  } finally {
    if (!finished) reader.cancel().catch(() => {});
  }
}

function isAllowed(origin, env) {
  if (!origin) return false;
  return String(env.ALLOWED_ORIGINS || '').split(',').some(entry => {
    const value = entry.trim();
    if (value !== origin) return false;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.origin === value;
    } catch {
      return false;
    }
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
  const url = new URL(request.url);
  if (url.pathname === '/' || url.pathname === '/health') {
    if (url.search) return reply(400, { error: 'invalid_health_request' });
    if (request.method !== 'GET') {
      headers.set('Allow', 'GET');
      return reply(405, { error: 'method_denied' });
    }
    return reply(200, {
      status: 'ok',
      version: VERSION,
      integrationConfigured: env.GINGERRUSH_AUTHORIZED === 'true' &&
        String(env.ALLOWED_ORIGINS || '').split(',').some(entry => isAllowed(entry.trim(), env)),
    });
  }
  if (!allowed) return reply(403, { error: 'origin_denied' });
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
    let response;
    try {
      response = await fetchUpstream('https://gingerrush.com/download/package/' + md5, {
        method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: { Accept: 'application/json', Origin: origin },
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError';
      const code = timedOut ? 'upstream_timeout' : 'upstream_transport_failed';
      logFailure(timedOut ? 'upstream_timeout' : 'upstream_fetch', error);
      return reply(timedOut ? 504 : 502, { error: code });
    }
    if (!response.ok) {
      const retry = retryAfter(response);
      if (retry) headers.set('Retry-After', retry);
      // Cancel the error body without exposing it or following redirects.
      if (response.body) response.body.cancel().catch(() => {});
      const status = response.status;
      if ([401, 403, 404, 429, 451, 503].includes(status)) {
        return reply(status, { error: status === 429 ? 'rate_limited' : 'upstream_unavailable', upstreamStatus: status });
      }
      return reply(502, { error: 'upstream_unavailable', upstreamStatus: status });
    }
    let data;
    try { data = await readJson(response); }
    catch (error) {
      const code = error instanceof MetadataError ? error.code : 'metadata_stream_failed';
      const phase = error instanceof MetadataError ? error.phase : 'body';
      logFailure(phase, error, response.status);
      return reply(502, { error: code, upstreamStatus: response.status, ...(error?.details || {}) });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return reply(502, { error: 'invalid_metadata', upstreamStatus: response.status });
    }
    if (data.banned || data.denied || data.error ||
        ['denied', 'forbidden', 'banned', 'embed_not_allowed', 'hotlink_detected'].includes(data.status)) {
      return reply(403, { error: 'package_denied' });
    }
    if (!isPixeldrainLink(data.downloadURL)) {
      return reply(502, { error: 'invalid_download_url', upstreamStatus: response.status });
    }
    if (!Array.isArray(data.songs)) {
      return reply(502, { error: 'invalid_song_list', upstreamStatus: response.status });
    }
    const requestedChartListed = data.songs.some(song => {
      const hash = song?.md5;
      return typeof hash === 'string' && hash.length === 32 && MD5.test(hash) && hash.toLowerCase() === md5;
    });
    if (!requestedChartListed) return reply(404, { error: 'requested_chart_not_listed', upstreamStatus: response.status });
    const fileName = typeof data.fileName === 'string' && /^[^/\\\x00-\x1f\x7f]{1,160}\.(?:zip|7z)$/i.test(data.fileName)
      ? data.fileName : 'gingerrush_' + md5 + '.7z';
    const fileSize = Number.isSafeInteger(data.fileSize) && data.fileSize > 0 && data.fileSize <= 256 * 1024 * 1024
      ? data.fileSize : 0;
    return reply(200, {
      banned: false, downloadURL: data.downloadURL, fileName, fileSize,
      // The caller only needs proof that the selected chart was listed. Keep
      // the normalized response compact for clients with smaller body limits.
      songs: [{ md5 }],
    });
  } catch (error) {
    logFailure('validation', error);
    return reply(502, { error: 'metadata_validation_failed' });
  }
}

export default { fetch: (request, env) => handle(request, env) };
