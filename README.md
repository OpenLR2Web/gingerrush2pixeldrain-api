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

The checked-in configuration deliberately sets `GINGERRUSH_AUTHORIZED = "false"`. Enable it in the Wrangler configuration and redeploy only once you have GingerRush's authorization. Set `ALLOWED_ORIGINS` to a comma-separated list of exact HTTPS game origins. An origin has no path, so a GitHub Pages origin applies to every project on that hostname. Browser CORS is not authentication and does not protect the free quota from non-browser clients.

## API

`GET /download/package/<32 hex MD5>` accepts no query string. Successful JSON contains `downloadURL`, `fileName`, `fileSize`, `banned: false`, and `songs` with validated MD5s. The requested MD5 must appear in the metadata. The resolver returns only approved HTTPS Pixeldrain URLs. A denial or banned response exposes no download link. HTTP 429 and valid Retry-After values are preserved, and upstream redirects are refused.

A browser can open a permitted result in a new tab. Pixeldrain still controls access, and the browser decides whether to show a page or save a file and where to save it. The resolver cannot read or import a file from the player's device.

## Test

Run `node --test worker.test.mjs`. All fixtures are synthetic and every upstream request is mocked.

Licensed under [MIT-0](LICENSE).
