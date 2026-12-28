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
    assert.equal((await response.json()).downloadURL, undefined);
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
