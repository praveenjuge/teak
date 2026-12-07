# App API

The web, Apple and Android apps call every backend function they use over plain HTTP with their AuthKit session: `POST /app/<module>/<name>` with the function's arguments as the JSON body, answered by the Core Worker's backend in the wire format of `packages/shared/wireValue.ts`. Requests arrive at `/api/app/...` on the API host.

## Sub-features

- `app-api-parity` (**Parity**): every function in `packages/shared/appApiContract.ts`, with the arguments and result `packages/shared/appFunctions.ts` gives it.
- `app-api-writes` (**Write**), `app-api-signed-out` (**Signed out**), `app-api-edge` (**Edge proxy**: a bearer skips edge rate limits).
- `app-api-errors` (**Errors**; also a bad cursor 400 `INVALID_CURSOR`, a `RATE_LIMITED` error 429 with `Retry-After`).
- `app-api-clients-through-edge`: the web app (browser and server-side loads) and native release builds call only `https://teakvault.com/api` (`VITE_PUBLIC_API_URL`, `TEAK_APP_API_URL`, `APP_API_URL`), the CSP allows it. Locally the web app calls the Core Worker's `/api` (`VITE_PUBLIC_API_URL` = `urls.apiOrigin`) and native E2E launches the Core Worker (`http://localhost:<coreWorker port>/api`). Native Debug builds take theirs from the same build settings.

## How to get to it (user POV)

- The web app calls it for everything, including server-side first renders (`apps/web/src/lib/pageQueries.ts`, over the web Worker's `CORE_WORKER` service binding) and the sign-up check; [apple](./apple.md) too. Android calls `/v1` instead ([android](./android.md), `android-v1`).
- Directly: `$SITE/app/<module>/<name>` (`urls.apiOrigin`). Through the edge: `https://teakvault.com/api/app/...`, locally `http://localhost:<coreWorker port>/api/app/...`.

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
- **Clients through the edge.** Sign in to the web app: the network log (`read_network_requests`) shows every `/v1/...` and `/app/...` call on `urls.apiOrigin` (cards go through `/v1`, file uploads through `/app/cards/...`); the CSP's `connect-src` lists it. `grep -E "POST /api/app/" .agents/.state/stack.log` shows them, server renders and native E2E launches ([android](./android.md), [apple](./apple.md)) included. Release: `BuildConfig.APP_API_URL` and `TeakAppAPIURL` in `Info.plist` are `https://teakvault.com/api`.

## Gotchas

- Locally the routes are this checkout's Core Worker, live on save.
- Bodies use the wire format (`packages/shared/wireValue.ts`): a 64-bit integer is `{"$integer": "<base64>"}`, bytes `{"$bytes": "<base64>"}`; an empty body is `{}`.
- An expired token is treated as signed out (200 `null`, 401 on writes), not an error.
- `scripts/repo/app-api.test.ts` fails when an app calls an unlisted function or the committed `openapi.json` is stale; regenerate with `bun --no-env-file run scripts/app-api/openapi.ts`.
