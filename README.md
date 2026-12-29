# GingerRush metadata resolver

A Cloudflare Worker that requests package metadata from GingerRush and returns a validated Pixeldrain URL and package details. It never contacts Pixeldrain or handles archive bytes. Use it only when GingerRush authorizes this server-side lookup.

## Deploy

In Cloudflare **Workers & Pages**, import `OpenLR2Web/gingerrush2pixeldrain-api` from GitHub and use:

| Setting | Value |
| --- | --- |
| Worker name | `gingerrush2pixeldrain-api` |
| Production branch | `main` |
| Root directory | `/` |
| Build command | `node --test worker.test.mjs` |
| Deploy command | `npx wrangler deploy` |
| Preview builds | Disabled |

The Worker name must match `wrangler.toml`. Cloudflare shows the deployed `workers.dev` URL. From this directory, the CLI sequence is:

```sh
node --test worker.test.mjs
npx wrangler login
npx wrangler deploy
```

Set these deployed Worker text variables in **Settings → Variables and Secrets**:

- `ALLOWED_ORIGINS`: comma-separated exact HTTPS game origins, with no path. For example, `https://openlr2web.github.io`. A GitHub Pages origin applies to every project on that hostname.
- `GINGERRUSH_AUTHORIZED`: `true` only after GingerRush authorizes this server-side integration. Leave it unset or `false` otherwise.

The checked-in Wrangler config omits both names from `[vars]` and uses `keep_vars = true`, so Git deployments preserve dashboard values. Build environment variables do not configure deployed Worker bindings. Browser CORS only restricts browser origins; it is not authentication for non-browser clients.

## API

`GET /` and `GET /health` return status, version, and whether both required integration settings are present. The health response does not make an upstream request or reveal lookup data. A request with an `Origin` header is not needed for health.

`GET /download/package/<32 hex MD5>` accepts no query string and requires an exact allowed `Origin`. Successful JSON contains `downloadURL`, `fileName`, `fileSize`, `banned: false`, and a one-entry `songs` list containing the requested validated MD5. The requested MD5 must appear in the upstream metadata. The response contains no archive bytes.

Only credential-free HTTPS URLs on the official `pixeldrain.com` or `pixeldrain.net` hosts are accepted. Supported public path forms include `/u/<file-id>`, `/api/file/<file-id>`, `/d/<share-id>` and nested viewer paths, and `/api/filesystem/<share-id>/<path>`. Private `/me` paths, credentials, fragments, query options, malformed encodings, and traversal paths are rejected. The Worker does not contact Pixeldrain or test whether a public link works. It does not rewrite provider links to bypass access restrictions.

Denied or banned responses contain no download link. The Worker refuses upstream redirects, preserves upstream status codes 401, 403, 404, 429, 451, and 503, and keeps valid `Retry-After` values. Other upstream HTTP errors return 502 with a safe `error` code and numeric `upstreamStatus`. The Worker accepts at most 8 MiB of JSON metadata and reads it in bounded chunks. Metadata failures identify `upstream_transport_failed`, `upstream_timeout`, `metadata_content_type_invalid`, `metadata_content_length_invalid`, `metadata_too_large`, `metadata_body_missing`, `metadata_stream_failed`, `metadata_invalid_utf8`, or `metadata_invalid_json`; successful upstream responses that fail schema checks include `upstreamStatus: 200`. Oversize errors include only `observedBytes` and `limitBytes`. Worker logs include only a failure phase, a sanitized error class, upstream status, and bounded size counts. They omit request hashes, response bodies, URLs, and exception messages. A game can open a returned link after a user action. Pixeldrain controls access and whether the browser shows a page or saves a file. The Worker cannot bypass provider refusal, choose a local save destination, or import an archive into the game.

## Tests and license

Run `node --test worker.test.mjs`. Fixtures are synthetic and all GingerRush requests are mocked.

Licensed under [MIT-0](LICENSE).
