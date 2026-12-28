# GingerRush to Pixeldrain API

A Cloudflare Worker that makes a credential-free request to GingerRush's package metadata endpoint and returns a validated Pixeldrain link and minimal package metadata. The Worker never contacts Pixeldrain or handles package bytes. Use it only where GingerRush authorizes the server-side integration.

## Deploy from GitHub

Cloudflare Workers Free provides a `workers.dev` URL and currently includes 100,000 requests per day per Cloudflare account. In **Workers & Pages**, create a Worker by importing a Git repository. Select GitHub and authorize Cloudflare for `OpenLR2Web/gingerrush2pixeldrain-api`. Use these settings:

| Setting | Value |
| --- | --- |
| Worker name | `gingerrush2pixeldrain-api` |
| Repository | `OpenLR2Web/gingerrush2pixeldrain-api` |
| Production branch | `main` |
| Root directory | Repository root (`/` or leave the default) |
| Build command | `node --test worker.test.mjs` |
| Deploy command | `npx wrangler deploy` |
| Preview builds | Disabled |

The worker name must match `wrangler.toml`. The dashboard displays the deployment URL. See [Workers Git integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/), [build configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/), and [Free plan limits](https://developers.cloudflare.com/workers/platform/limits/).

For a CLI deployment from this directory, run `node --test worker.test.mjs`, `npx wrangler login`, then `npx wrangler deploy`.

In the **deployed Worker** under **Settings → Variables and Secrets**, set these runtime text variables:

- `ALLOWED_ORIGINS` is a comma-separated list of exact HTTPS game origins. For example, `https://openlr2web.github.io`. A GitHub Pages origin applies to every project on that hostname.
- `GINGERRUSH_AUTHORIZED` is `true` only once GingerRush has authorized your integration. An unset variable keeps upstream lookups disabled.

Before merging into the production branch, confirm both values in the Worker dashboard and confirm the Git deploy command uses this repository's Wrangler config. The config sets `keep_vars = true` and omits both names from `[vars]`, so Wrangler can preserve the dashboard values on Git deployments. After deployment, open `/` and confirm the reported version and `integrationConfigured` state. Build environment variables are separate from deployed Worker bindings. Browser CORS is not authentication and does not protect the free quota from non-browser clients. See [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/) and [Workers variables](https://developers.cloudflare.com/workers/configuration/environment-variables/).

## API

`GET /download/package/<32 hex MD5>` accepts no query string. Successful JSON contains `downloadURL`, `fileName`, `fileSize`, `banned: false`, and `songs` with validated MD5s. The requested MD5 must appear in the metadata. The resolver returns approved HTTPS Pixeldrain URLs unchanged. Supported paths on `pixeldrain.com` and `pixeldrain.net` (including their `www` hosts) are:

- `/u/<file-id>` and `/api/file/<file-id>`.
- `/d/<8-character-share-id>` and nested viewer paths.
- `/api/filesystem/<8-character-share-id>/<encoded-path>`.

Private `/me` paths, credentials, fragments, query options, malformed escapes and traversal are excluded. Accepting a public link format does not establish that the share is accessible. The Worker does not contact Pixeldrain. See the [Pixeldrain API](https://pixeldrain.net/api) and [filesystem sharing guide](https://pixeldrain.net/filesystem).

A denial or banned response exposes no download link. HTTP 429 and valid Retry-After values are preserved, and upstream redirects are refused. Clients can open a provider-returned viewer URL as supplied. If direct download is denied, present the provider's official page and manual import rather than rewriting or retrying the blocked link. Pixeldrain still controls access, and the browser decides whether to show a page or save a file and where to save it.

`GET /` and `GET /health` return `{ "status": "ok", "version": "1.1.0", "integrationConfigured": false }` without an Origin header, lookup data, or upstream traffic. The boolean reports whether authorization is enabled and an HTTPS origin is configured. It does not check live upstream authorization or availability. The lookup still requires an approved Origin header, so opening a lookup URL in the address bar returns `origin_denied`.

## Test

Run `node --test worker.test.mjs`. All fixtures are synthetic and every upstream request is mocked.

Licensed under [MIT-0](LICENSE).
