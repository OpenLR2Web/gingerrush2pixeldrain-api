import assert from 'node:assert/strict';
import test from 'node:test';
import { handle } from './worker.mjs';

const hash = 'a'.repeat(32);
const origin = 'https://game.example';
const env = { ALLOWED_ORIGINS: origin, GINGERRUSH_AUTHORIZED: 'true' };
const route = '/download/package/' + hash;
const request = (path = route, headers = { origin }, method = 'GET') =>
  new Request('https://resolver.example' + path, { headers, method });
const allowedPackage = {
  downloadURL: 'https://pixeldrain.com/u/SYNTHETIC_fixture',
  fileName: 'fixture.zip', songs: [{ md5: hash, title: 'Synthetic title' }],
};

test('looks up only fixed metadata route and returns only validated fields', async () => {
  let calls = 0;
  const response = await handle(request(), env, async (url, options) => {
    calls++;
    assert.equal(url, 'https://gingerrush.com' + route);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, { Accept: 'application/json', Origin: origin });
    return Response.json({ ...allowedPackage, private: 'discard', cookie: 'discard' });
  });
  assert.equal(calls, 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    banned: false, downloadURL: allowedPackage.downloadURL, fileName: 'fixture.zip',
    fileSize: 0, songs: [{ md5: hash }],
  });
});

test('rejects disabled integration, wrong origin, route, query and method before upstream', async () => {
  const fail = () => assert.fail('unexpected upstream request');
  for (const [req, config, status] of [
    [request(), { ...env, GINGERRUSH_AUTHORIZED: 'false' }, 503],
    [request(route, {}), env, 403],
    [request(route, { origin: 'https://game.example.attacker.test' }), env, 403],
    [request('/download/package/invalid'), env, 400],
    [request(route + '?url=https://other.example'), env, 400],
    [request(route, { origin }, 'POST'), env, 405],
  ]) assert.equal((await handle(req, config, fail)).status, status);
  const preflight = request(route, { origin, 'access-control-request-method': 'GET' }, 'OPTIONS');
  assert.equal((await handle(preflight, env, fail)).status, 204);
});

test('preserves upstream denied/rate limits and stops on redirects', async () => {
  for (const status of [401, 403, 404, 429, 451, 503, 302]) {
    let calls = 0;
    const response = await handle(request(), env, async () => {
      calls++;
      return new Response('Untrusted body', {
        status, headers: { 'Retry-After': '120', Location: 'https://other.example' },
      });
    });
    assert.equal(calls, 1);
    assert.equal(response.status, status === 302 ? 502 : status);
    assert.equal(response.headers.get('retry-after'), '120');
    assert.equal(response.headers.get('location'), null);
    const body = await response.json();
    assert.equal(body.downloadURL, undefined);
    assert.equal(body.upstreamStatus, status);
    assert.equal(body.error, status === 429 ? 'rate_limited' : 'upstream_unavailable');
  }
});

test('blocked and malformed metadata cannot return a link', async () => {
  for (const [fields, status] of [
    [{ banned: true }, 403], [{ denied: true }, 403],
    [{ error: 'embed_not_allowed' }, 403], [{ status: 'hotlink_detected' }, 403],
    [{ downloadURL: 'https://pixeldrain.com.other.example/u/fixture' }, 502],
    [{ downloadURL: 'https://user@pixeldrain.com/u/fixture' }, 502],
    [{ downloadURL: 'https://pixeldrain.com/u/fixture?token=secret' }, 502],
    [{ downloadURL: 'http://pixeldrain.com/u/fixture' }, 502],
    [{ songs: [] }, 404], [{ songs: [{ md5: 'b'.repeat(32) }] }, 404],
  ]) {
    const response = await handle(request(), env, async () => Response.json({ ...allowedPackage, ...fields }));
    assert.equal(response.status, status);
    assert.equal((await response.json()).downloadURL, undefined);
  }
  const oversized = await handle(request(), env, async () => Response.json({ extra: 'x'.repeat(140_000) }));
  assert.equal(oversized.status, 502);
});

test('public health reports version and configuration without fetching upstream', async () => {
  for (const path of ['/', '/health']) {
    for (const [config, configured] of [
      [env, true], [{}, false], [{ ...env, GINGERRUSH_AUTHORIZED: 'false' }, false],
      [{ ...env, ALLOWED_ORIGINS: 'https://game.example/game/' }, false],
    ]) {
      const response = await handle(request(path, {}), config, () => assert.fail('health contacted upstream'));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
      assert.deepEqual(await response.json(), { status: 'ok', version: '1.2.0', integrationConfigured: configured });
    }
  }
  assert.equal((await handle(request('/health', {}, 'POST'), env, () => assert.fail())).status, 405);
  const denied = await handle(request(route, {}), env, () => assert.fail('lookup contacted upstream'));
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'origin_denied' });
});

test('allows official file and shared filesystem paths without changing the supplied URL', async () => {
  for (const downloadURL of [
    'https://pixeldrain.com/u/fake1234',
    'https://pixeldrain.net/api/file/fake1234',
    'https://pixeldrain.net/api/filesystem/fake1234/Synthetic%20fixture.7z',
    'https://pixeldrain.com/api/filesystem/fake1234/folder/Synthetic%20%E3%81%82.zip',
    'https://pixeldrain.com/d/fake1234',
    'https://www.pixeldrain.net/d/fake1234/folder/Synthetic%20fixture.zip',
  ]) {
    const response = await handle(request(), env,
      async () => Response.json({ ...allowedPackage, downloadURL }));
    assert.equal(response.status, 200, downloadURL);
    assert.equal((await response.json()).downloadURL, downloadURL);
  }
});

test('rejects private shares, traversal, malformed paths and URL options', async () => {
  for (const suffix of [
    '/api/filesystem/me/fake.zip', '/d/me', '/d/short', '/api/filesystem/fake1234',
    '/api/filesystem/fake1234/../other123/file.zip',
    '/api/filesystem/fake1234/%2e%2E/file.zip',
    '/d/fake1234/%252e%252e/file.zip', '/d/fake1234/dir%2Ffake.zip',
    '/d/fake1234/dir%5cfake.zip', '/d/fake1234/%00.zip',
    '/d/fake1234//file.zip', '/d/fake1234/file%.zip', '/d/fake1234/%C0%AF.zip',
    '/d/fake1234/file.zip?attach', '/d/fake1234/file.zip#fragment', '/api/admin/fake1234',
  ]) {
    const response = await handle(request(), env,
      async () => Response.json({ ...allowedPackage, downloadURL: 'https://pixeldrain.net' + suffix }));
    assert.equal(response.status, 502, suffix);
    assert.equal((await response.json()).downloadURL, undefined);
  }
});

test('classifies upstream transport, timeout, content type, UTF-8 and JSON failures safely', async () => {
  for (const [fetcher, status, code] of [
    [async () => { throw new TypeError('secret URL and body must not be returned'); }, 502, 'upstream_transport_failed'],
    [async () => { const error = new Error('private detail'); error.name = 'TimeoutError'; throw error; }, 504, 'upstream_timeout'],
  ]) {
    const response = await handle(request(), env, fetcher);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: code });
  }
  for (const [responseFromUpstream, code, phase] of [
    [() => new Response('{"ok":true}', { headers: { 'content-type': 'text/html' } }), 'metadata_content_type_invalid', 'content_type'],
    [() => new Response('{"bad":', { headers: { 'content-type': 'application/json' } }), 'metadata_invalid_json', 'parse'],
    [() => new Response(new Uint8Array([0xff]), { headers: { 'content-type': 'application/json' } }), 'metadata_invalid_utf8', 'decode'],
  ]) {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args);
    try {
      const response = await handle(request(), env, async () => responseFromUpstream());
      assert.equal(response.status, 502);
      assert.deepEqual(await response.json(), { error: code, upstreamStatus: 200 });
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0][0], 'gingerrush_resolver_failure');
      assert.deepEqual(JSON.parse(warnings[0][1]), { phase, errorClass: 'Error', upstreamStatus: 200 });
      assert.equal(JSON.stringify(warnings).includes('private detail'), false);
    } finally { console.warn = originalWarn; }
  }
});

test('classifies upstream body stream failures without exposing reader details', async () => {
  const body = new ReadableStream({
    pull(controller) { controller.error(new Error('private body bytes')); },
  });
  const response = await handle(request(), env, async () => new Response(body, {
    headers: { 'content-type': 'application/json' },
  }));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'metadata_stream_failed', upstreamStatus: 200 });
});

test('accepts large valid metadata and large song lists above the former caps', async () => {
  const songs = Array.from({ length: 1800 }, (_, index) => ({
    md5: index.toString(16).padStart(32, '0'), title: `Synthetic chart ${index} ${'x'.repeat(90)}`,
  }));
  songs.push({ md5: hash, title: 'Requested synthetic chart' });
  const input = { ...allowedPackage, songs };
  const serialized = JSON.stringify(input);
  assert.ok(Buffer.byteLength(serialized) > 128 * 1024);
  const response = await handle(request(), env, async () => Response.json(input));
  assert.equal(response.status, 200);
  const output = await response.json();
  assert.deepEqual(output.songs, [{ md5: hash }]);
});

test('accepts a streamed body at the 8 MiB bound and rejects oversize bodies with safe byte counts', async () => {
  const base = JSON.stringify({ ...allowedPackage, padding: '' });
  const targetLength = 8 * 1024 * 1024;
  const body = base.replace('"padding":""', `"padding":"${'x'.repeat(targetLength - Buffer.byteLength(base))}"`);
  assert.equal(Buffer.byteLength(body), targetLength);
  const accepted = await handle(request(), env, async () => new Response(body, {
    headers: { 'content-type': 'application/json' },
  }));
  assert.equal(accepted.status, 200);
  assert.deepEqual((await accepted.json()).songs, [{ md5: hash }]);

  const contentLengthRejected = await handle(request(), env, async () => new Response('{}', {
    headers: { 'content-type': 'application/json', 'content-length': String(targetLength + 1) },
  }));
  assert.equal(contentLengthRejected.status, 502);
  assert.deepEqual(await contentLengthRejected.json(), {
    error: 'metadata_too_large', upstreamStatus: 200,
    observedBytes: targetLength + 1, limitBytes: targetLength,
  });
  const farOversizeLength = await handle(request(), env, async () => new Response('{}', {
    headers: { 'content-type': 'application/json', 'content-length': String(targetLength * 100) },
  }));
  assert.deepEqual(await farOversizeLength.json(), {
    error: 'metadata_too_large', upstreamStatus: 200,
    observedBytes: targetLength + 1, limitBytes: targetLength,
  });

  const overLimit = new Uint8Array(targetLength + 1);
  const streamedRejected = await handle(request(), env, async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(overLimit); controller.close(); },
  }), { headers: { 'content-type': 'application/json' } }));
  assert.equal(streamedRejected.status, 502);
  assert.deepEqual(await streamedRejected.json(), {
    error: 'metadata_too_large', upstreamStatus: 200,
    observedBytes: targetLength + 1, limitBytes: targetLength,
  });
});

test('does not relax exact requested MD5 match for a large song list', async () => {
  const songs = Array.from({ length: 1500 }, (_, index) => ({
    md5: index.toString(16).padStart(32, '0'), title: 'Synthetic chart',
  }));
  const response = await handle(request(), env, async () => Response.json({ ...allowedPackage, songs }));
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'requested_chart_not_listed', upstreamStatus: 200 });
});
