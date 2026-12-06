# App API

The web, Apple and Android apps call every backend function they use over plain HTTP with their AuthKit session: `POST /app/<module>/<name>` with the function's arguments as the JSON body, answered by teak-api with the same JSON a Convex client got. Requests reach teak-api directly or through the Core Worker's edge proxy at `/api/app/...`.

## Sub-features

- `app-api-parity` (**Parity**): every function in `packages/convex/shared/appApiContract.ts`; a byte-for-byte comparison with the Convex client needs a Convex deployment.
- `app-api-writes` (**Write**), `app-api-signed-out` (**Signed out**), `app-api-edge` (**Edge proxy**: a bearer skips edge rate limits).
- `app-api-errors` (**Errors**; also a bad cursor 400 `INVALID_CURSOR`, a `RATE_LIMITED` error 429 with `Retry-After`).
- `app-api-moved-account` (Convex only, unreachable locally; never mark a real account): an account marked moved (`movedToCloudflareAt`, `accountMove:setMovedToCloudflare`) gets 403 `UPDATE_REQUIRED` ("This version of Teak can no longer sync. Update Teak from the App Store or Google Play to keep using it.") on every app function, nothing written; sign-in (`workosBootstrap:ensureUser`) still answers `ok`. Its `/v1` and MCP answer 403 `FORBIDDEN` "This account has moved to Teak's new servers. Send requests to https://teakvault.com/api.".
- `app-api-old-builds` (Convex only, unreachable locally): with `OLD_BUILDS_MUST_UPDATE` `true`, builds before 1.0.98 calling Convex directly get `UPDATE_REQUIRED` unless their WorkOS session (`sid`) is in `appApiSessions`; sign-in still answers `ok`. Unset, nothing is refused.
- `app-api-clients-through-edge`: the web app (browser and server-side loads) and native release builds call only `https://teakvault.com/api` (`VITE_PUBLIC_API_URL`, `TEAK_APP_API_URL`, `APP_API_URL`), never `.convex.site`; the CSP allows it. Locally the web app calls teak-api directly (`VITE_PUBLIC_API_URL` = `urls.apiOrigin`) and native E2E launches the Core Worker (`http://localhost:<coreWorker port>/api`). Native Debug builds default to the dev deployment's `.convex.site`.

## How to get to it (user POV)

- The web app calls it for everything, including server-side first renders (`apps/web/src/lib/firstLoadSeeds.ts`) and the sign-up check; [apple](./apple.md) and [android](./android.md) too.
- Directly: `$SITE/app/<module>/<name>` (`urls.apiOrigin`). Through the edge: `https://teakvault.com/api/app/...`, locally `http://localhost:<coreWorker port>/api/app/...`.
- OpenAPI (not served): `packages/convex/appApi/openapi.json`.

## Driving it with curl and scripts/api-key.ts

Preconditions: the stack is up and the doctor passes. Get a 15-minute session token (rerun when calls turn signed out):

```bash
bun .agents/skills/verify-teak/scripts/api-key.ts session
export TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
export SITE="$(jq -r .apiUrl .agents/.state/verify/session.json)"
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
app() { curl -sS -w '  [%{http_code}]\n' -X POST "$SITE/app/$1" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "${2:-{\}}"; }
```

Steps (save each to `$E/app-<step>.txt`):

- **Parity.** `app auth/getCurrentUser`, `app cards/trashCount`, `app folders/listFolders`, `app cards/searchCardsPaginated '{"paginationOpts":{"cursor":null,"numItems":5}}'`: 200 with the account's data (its email, the "Start here" folder).
- **Write.** `app cards/createCard '{"content":"verify-<run-id> app api"}'`: 200 with an id; `GET $SITE/v1/cards/<id>` ([api-cli-mcp](./api-cli-mcp.md)) or a web search shows it. `app cards/updateCardField '{"cardId":"<id>","field":"delete"}'`: 200 `null`, in Trash.
- **Signed out.** No `Authorization`: `auth/getAuthMode` 200; `auth/getCurrentUser` 200 `null`; `cards/createCard` 401 `{"code":"UNAUTHENTICATED",…,"data":{"code":"UNAUTHENTICATED",…}}`. `Bearer aaa.bbb.ccc`: the same.
- **Errors.** `app cards/getCard` (no `id`): 400 `INVALID_INPUT` naming it; `app admin/deleteEverything`: 404; `curl -i "$SITE/app/cards/trashCount"` (GET): 404 `No such route`; `curl -i -X OPTIONS "$SITE/app/cards/trashCount" -H "Origin: $(jq -r .urls.appOrigin .agents/.state/stack.json)" -H "Access-Control-Request-Method: POST"`: 204, `Access-Control-Allow-Origin: *`.
- **Edge proxy.** Repeat **Parity** with `SITE=http://localhost:<coreWorker port>/api` (`ports.coreWorker`): same bodies; never 429 with a bearer.
- **Clients through the edge.** Sign in to the web app: the network log (`read_network_requests`) shows every `/app/...` call on `urls.apiOrigin` and none on `.convex.site` or `.convex.cloud`; the CSP's `connect-src` lists it. `grep -E "POST /app/" .agents/.state/stack.log` shows teak-api's lines, server-side seeds included. Native E2E launches ([android](./android.md), [apple](./apple.md)) log the Core Worker's `POST /api/app/...`. Release: `BuildConfig.APP_API_URL` and `TeakAppAPIURL` in `Info.plist` are `https://teakvault.com/api`.

## Gotchas

- Locally the routes are this checkout's teak-api, live on save.
- Bodies use Convex's JSON: a 64-bit integer is `{"$integer": "<base64>"}`, bytes `{"$bytes": "<base64>"}`; an empty body is `{}`.
- An expired token is treated as signed out (200 `null`, 401 on writes), not an error.
- `scripts/repo/app-api.test.ts` fails when an app calls an unlisted function or the committed `openapi.json` is stale; regenerate with `bun --no-env-file run scripts/app-api/openapi.ts`.
