# Cloudflare Pages release procedure

## Build configuration

| Setting            | Value                        |
| ------------------ | ---------------------------- |
| Project            | `revix-app`                  |
| Framework preset   | None                         |
| Root directory     | Repository root              |
| Node.js            | `22.23.4` from `.nvmrc`      |
| Dependency install | Locked install with `npm ci` |
| Build command      | `npm run build`              |
| Build output       | `dist`                       |
| Hosting mode       | Pages static assets          |

The root `404.html` prevents missing asset requests from resolving to the application shell. Pages applies the generated `_headers` to static responses. Keep custom proxy transformations disabled for application assets so the release manifest can verify response bytes. HTTP compression is supported because verification uses the browser-decoded response body. The English traineddata also has an independently pinned raw form for hosts that expose an already decompressed response. [Pages static serving](https://developers.cloudflare.com/pages/configuration/serving-pages/) · [Pages response headers](https://developers.cloudflare.com/pages/configuration/headers/) · [Pages asset limits](https://developers.cloudflare.com/pages/platform/limits/)

The local acceptance run used Wrangler Pages 4.174.0 to verify the static headers, canonical index redirect, MIME types, 404 behavior, service-worker activation and offline reload. [Pages local development](https://developers.cloudflare.com/pages/functions/local-development/)

## Version and approval

The owner authorized the v0.8.0 release. The package and lock metadata are both set to `0.8.0`. Build the verified release commit using the locked dependencies. The service worker release identifier hashes the built release assets, their paths and groups, the response-header configuration, the worker and verifier code, and the package version. A package version change creates a new cache identity. Keep the validated previous deployment available for rollback.

Deploy to an authorized Pages preview before promoting to production. On the deployed preview, verify shell/worker/manifest status, CSP, cache policy, JavaScript module and WASM MIME types, static 404 handling and a successful English OCR pass. Verify a first offline preparation, cold offline reload and a two-release transition with multiple tabs. Observe that the old release continues to serve its cached shell while a replacement is waiting. Promote only after preview verification. Repeat those smoke checks on the production origin, verify the deployed package version and release identifier, record the deployment URL and acceptance evidence, and then close Phase 10.

If production smoke checks fail, roll back via Pages to the last verified deployment. Existing open windows continue to defer worker activation. Ask affected users to export any recoverable work and close all REVIX tabs and app windows before reopening. [Cloudflare Pages rollbacks](https://developers.cloudflare.com/pages/configuration/rollbacks/)
