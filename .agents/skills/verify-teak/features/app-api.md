# App API

The web, Apple and Android apps can reach every Convex function they call over plain HTTP, signed in with their AuthKit session: `POST /app/<module>/<name>` with the function's arguments as the JSON body answers with the same value the Convex client gets. Requests reach the backend (teak-api, or Convex for an account still there) directly or through the Core Worker's edge proxy at `/api/app/...`; on the local stack the backend is teak-api.

## Sub-features

- `app-api-parity` answers each listed function (`packages/convex/shared/appApiContract.ts`) with the same JSON the Convex client returns for the same session, directly and through the edge proxy. The comparison with the Convex client needs a Convex deployment; the local stack has only teak-api.
- `app-api-writes` runs mutations and actions: a card created with `cards/createCard` is readable through `/v1` and the app, and `cards/updateCardField` with `field: "delete"` moves it to Trash.
- `app-api-signed-out` keeps each function's own signed-out answer: `auth/getAuthMode` answers, `auth/getCurrentUser` answers `null`, and a write answers 401 `UNAUTHENTICATED` with the function's ConvexError `data`. A made-up bearer is the same as none.
- `app-api-errors` answers a refused argument (missing or extra field) with 400 `INVALID_INPUT` and Convex's `ArgumentValidationError` text, a bad pagination cursor with 400 `INVALID_CURSOR`, an unlisted function with 404 `NOT_FOUND`, any method but `POST` with 405 and `Allow: POST, OPTIONS` (Convex; teak-api answers 404 `{"code":"NOT_FOUND","error":"No such route"}`), a `RATE_LIMITED` function error with 429 and `Retry-After`, and the web app's preflight with 204 and `Access-Control-Allow-Origin: *`.
- `app-api-edge` passes a request with a bearer through the edge proxy without the edge rate limits; one without a bearer gets them like any request.
- `app-api-moved-account` refuses an account marked as moved to Cloudflare (`movedToCloudflareAt` on its `users` row, set by `accountMove:setMovedToCloudflare`): every app function answers 403 `UPDATE_REQUIRED` with "This version of Teak can no longer sync. Update Teak from the App Store or Google Play to keep using it.", which builds before 1.0.98 (they call Convex directly) show as written, and nothing is written; sign-in (`workosBootstrap:ensureUser`) alone answers `ok` without a write, so those builds reach a library that shows the message. `/v1` and MCP answer 403 `FORBIDDEN` "This account has moved to Teak's new servers. Send requests to https://teakvault.com/api.". Clearing the mark lets the account back in. Convex only: the local stack has no Convex, so this isn't reachable there.
- `app-api-old-builds` refuses builds before 1.0.98 on every account while Convex's `OLD_BUILDS_MUST_UPDATE` is `true`: a signed-in call over Convex's own client answers `UPDATE_REQUIRED` (the same message) unless its WorkOS session (`sid`) has called the app API first, which records it in `appApiSessions`; sign-in alone still answers `ok`, so those builds reach a library that shows the message. The web app and current native builds call the app API, so they keep working; the extension, Raycast, the CLI and MCP use `/v1` with their own tokens and aren't touched. Unset, nothing is refused or recorded. Convex only: not reachable on the local stack.
- `app-api-clients-through-edge` the web app (in the browser and in its server-side loads) and the native apps' release builds call the app API only through the edge proxy (`VITE_PUBLIC_API_URL`, `TEAK_APP_API_URL`, `APP_API_URL` = `https://teakvault.com/api`), never `.convex.site`; the page's CSP lets it connect there. On the local stack, the native E2E launches call the stack's Core Worker (`http://localhost:<coreWorker port>/api`), and the web app calls teak-api directly (`VITE_PUBLIC_API_URL` is `urls.apiOrigin`). Debug builds of the native apps still default to the dev deployment's `.convex.site`.

## How to get to it (user POV)

- The web app calls it for everything it shows and saves: in the browser, and on the server for each page's first render (its seeds, `apps/web/src/lib/firstLoadSeeds.ts`) and the sign-up check. [find](./find.md), [card-actions](./card-actions.md) and the rest drive it through the app; [apple](./apple.md) and [android](./android.md) call it too. Drive it directly with `curl`.
- Directly: `$SITE/app/<module>/<name>` (the stack's `urls.apiOrigin` in `.agents/.state/stack.json`, teak-api).
- Through the edge proxy: `https://teakvault.com/api/app/...` in production; on the local stack, `http://localhost:<coreWorker port>/api/app/...`.
- The OpenAPI document is `packages/convex/appApi/openapi.json`, not served.

## Driving it with curl and scripts/api-key.ts

Preconditions:

- The stack is up (`bun run dev --detach`) and the doctor passes; teak-api runs this checkout's code.
- Get a session token (15 minutes; run it again when calls start answering signed out):

```bash
bun .agents/skills/verify-teak/scripts/api-key.ts session
export TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
export SITE="$(jq -r .apiUrl .agents/.state/verify/session.json)"
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
app() { curl -sS -w '  [%{http_code}]\n' -X POST "$SITE/app/$1" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "${2:-{\}}"; }
```

Steps:

- **Parity.** `app auth/getCurrentUser`, `app cards/trashCount`, `app folders/listFolders` and `app cards/searchCardsPaginated '{"paginationOpts":{"cursor":null,"numItems":5}}'` each answer 200 with the account's own data (the onboarding "Start here" folder, the account's email). Save to `$E/app-parity.txt`. A byte-for-byte comparison with the Convex client (`ConvexHttpClient` with `setAuth("$TOKEN")`) needs a Convex deployment and a session of its WorkOS client; it isn't reachable on the local stack.
- **Write.** `app cards/createCard '{"content":"verify-<run-id> app api"}'` answers 200 with a card id; `GET $SITE/v1/cards/<id>` with an API key ([api-cli-mcp](./api-cli-mcp.md)), or the web app's search for the marker, shows the card. `app cards/updateCardField '{"cardId":"<id>","field":"delete"}'` answers 200 `null` and the card is in Trash. Save to `$E/app-write.txt`.
- **Signed out.** Without the `Authorization` header: `auth/getAuthMode` answers 200; `auth/getCurrentUser` answers 200 `null`; `cards/createCard` answers 401 `{"code":"UNAUTHENTICATED",…,"data":{"code":"UNAUTHENTICATED",…}}`. With `Authorization: Bearer aaa.bbb.ccc`, the same.
- **Errors.** `app cards/getCard` (no `id`) answers 400 `INVALID_INPUT` naming the missing field; `app admin/deleteEverything` answers 404; `curl -i "$SITE/app/cards/trashCount"` (GET) answers 404 `No such route` on teak-api (405 with `Allow: POST, OPTIONS` on Convex); `curl -i -X OPTIONS "$SITE/app/cards/trashCount" -H "Origin: $(jq -r .urls.appOrigin .agents/.state/stack.json)" -H "Access-Control-Request-Method: POST"` answers 204 with `Access-Control-Allow-Origin: *`. Save to `$E/app-errors.txt`.
- **Edge proxy.** Repeat **Parity** with `SITE` set to `http://localhost:<coreWorker port>/api` (`ports.coreWorker` in `.agents/.state/stack.json`): the same bodies. A request there with a bearer is never answered 429 by the edge.
- **Moved account.** Not reachable on the local stack: it marks a Convex `users` row (`accountMove:setMovedToCloudflare`), and no local stack runs Convex. Never mark a real account; report the step unreachable unless a non-production Convex deployment of this checkout is available.
- **Old builds.** Not reachable on the local stack: `OLD_BUILDS_MUST_UPDATE` is a Convex environment variable and builds before 1.0.98 call Convex directly. Report the step unreachable.
- **Clients through the edge.** Sign in to the web app and open the library. The browser's network log (`read_network_requests`, or DevTools) shows every `/app/...` call on `urls.apiOrigin` (teak-api; locally the web app skips the edge) and none on a `.convex.site` or `.convex.cloud` origin; the page's `Content-Security-Policy` header lists that origin in `connect-src`. `grep -E "POST /app/" .agents/.state/stack.log` shows teak-api's lines, including the server-side seeds before the first paint. Native: launch the app with `apps/android/scripts/e2e-session.ts` or `apps/apple/scripts/e2e-session.ts` (their [android](./android.md) and [apple](./apple.md) recipes) and the log shows the Core Worker's `POST /api/app/...` lines for its calls. Release builds: `BuildConfig.APP_API_URL` in the release APK and `TeakAppAPIURL` in a Release build's `Info.plist` are `https://teakvault.com/api`. Save to `$E/clients-edge.txt`.

## Gotchas

- On the local stack the routes are this checkout's teak-api, live on save. A Convex deployment without this checkout's functions answers every path "No matching routes found".
- Bodies are Convex's JSON: a 64-bit integer is `{"$integer": "<base64>"}`, bytes `{"$bytes": "<base64>"}`. An empty body is `{}`.
- Session tokens last 15 minutes; an expired one is treated as signed out (200 `null` from `getCurrentUser`, 401 on writes), not as an error.
- `scripts/repo/app-api.test.ts` fails when an app calls a function the list lacks, or the committed `openapi.json` is stale; regenerate it with `bun --no-env-file run scripts/app-api/openapi.ts`.
