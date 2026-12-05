# App API

The web, Apple and Android apps can reach every Convex function they call over plain HTTP, signed in with their AuthKit session: `POST /app/<module>/<name>` with the function's arguments as the JSON body answers with the same value the Convex client gets. Requests reach Convex directly or through the Core Worker's edge proxy at `/api/app/...`.

## Sub-features

- `app-api-parity` answers each listed function (`packages/convex/shared/appApiContract.ts`) with the same JSON the Convex client returns for the same session, directly and through the edge proxy.
- `app-api-writes` runs mutations and actions: a card created with `cards/createCard` is readable through the Convex client, and `cards/updateCardField` with `field: "delete"` moves it to Trash.
- `app-api-signed-out` keeps each function's own signed-out answer: `auth/getAuthMode` answers, `auth/getCurrentUser` answers `null`, and a write answers 401 `UNAUTHENTICATED` with the function's ConvexError `data`. A made-up bearer is the same as none.
- `app-api-errors` answers a refused argument (missing or extra field) with 400 `INVALID_INPUT` and Convex's `ArgumentValidationError` text, a bad pagination cursor with 400 `INVALID_CURSOR`, an unlisted function with 404 `NOT_FOUND`, any method but `POST` with 405 and `Allow: POST, OPTIONS`, a `RATE_LIMITED` function error with 429 and `Retry-After`, and the web app's preflight with 204 and `Access-Control-Allow-Origin: *`.
- `app-api-edge` passes a request with a bearer through the edge proxy without the edge rate limits; one without a bearer gets them like any request.
- `app-api-moved-account` refuses an account marked as moved to Cloudflare (`movedToCloudflareAt` on its `users` row, set by `accountMove:setMovedToCloudflare`): every app function answers 403 `UPDATE_REQUIRED` with "This version of Teak can no longer sync. Update Teak from the App Store or Google Play to keep using it.", which builds before 1.0.98 (they call Convex directly) show as written, and nothing is written; sign-in (`workosBootstrap:ensureUser`) alone answers `ok` without a write, so those builds reach a library that shows the message. `/v1` and MCP answer 403 `FORBIDDEN` "This account has moved to Teak's new servers. Send requests to https://teakvault.com/api.". Clearing the mark lets the account back in.
- `app-api-old-builds` refuses builds before 1.0.98 on every account while Convex's `OLD_BUILDS_MUST_UPDATE` is `true`: a signed-in call over Convex's own client answers `UPDATE_REQUIRED` (the same message) unless its WorkOS session (`sid`) has called the app API first, which records it in `appApiSessions`; sign-in alone still answers `ok`, so those builds reach a library that shows the message. The web app and current native builds call the app API, so they keep working; the extension, Raycast, the CLI and MCP use `/v1` with their own tokens and aren't touched. Unset, nothing is refused or recorded.
- `app-api-clients-through-edge` the web app (in the browser and in its server-side loads) and the native apps' release builds call the app API only through the edge proxy (`VITE_PUBLIC_API_URL`, `TEAK_APP_API_URL`, `APP_API_URL` = `https://teakvault.com/api`), never `.convex.site`; the page's CSP lets it connect there. On a local stack, the web app and the native E2E launches call the stack's Core Worker (`http://localhost:<coreWorker port>/api`). The shared dev deployment has no edge proxy, so `bun run dev` and Debug builds still call `.convex.site`.

## How to get to it (user POV)

- The web app calls it for everything it shows and saves: in the browser, and on the server for each page's first render (its seeds, `apps/web/src/lib/firstLoadSeeds.ts`) and the sign-up check. [find](./find.md), [card-actions](./card-actions.md) and the rest drive it through the app; [apple](./apple.md) and [android](./android.md) call it too. Drive it directly with `curl`.
- Directly: `$SITE/app/<module>/<name>` (the dev stack's `apiOrigin` in `.agents/.state/stack.json`).
- Through the edge proxy: `https://teakvault.com/api/app/...` in production; on a local stack (`bun run dev --local`), `http://localhost:<coreWorker port>/api/app/...`.
- The OpenAPI document is `packages/convex/appApi/openapi.json`, not served.

## Driving it with curl and scripts/api-key.ts

Preconditions:

- The dev stack runs this checkout's backend (`bun run dev --push --detach`), so the routes exist on the deployment.
- Get a session token (15 minutes; run it again when calls start answering signed out):

```bash
bun .agents/skills/verify-teak/scripts/api-key.ts session
export TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
export SITE="$(jq -r .apiUrl .agents/.state/verify/session.json)"
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
app() { curl -sS -w '  [%{http_code}]\n' -X POST "$SITE/app/$1" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "${2:-{\}}"; }
```

Steps:

- **Parity.** `app auth/getCurrentUser`, `app cards/trashCount`, `app folders/listFolders` and `app cards/searchCardsPaginated '{"paginationOpts":{"cursor":null,"numItems":5}}'` each answer 200 with the account's own data (the seeded "Start here" folder, the account's email). Save to `$E/app-parity.txt`. For a byte-for-byte comparison with the Convex client, run the same functions with `ConvexHttpClient` and `setAuth("$TOKEN")` and compare the JSON.
- **Write.** `app cards/createCard '{"content":"verify-<run-id> app api"}'` answers 200 with a card id; `GET $SITE/v1/cards/<id>` with an API key ([api-cli-mcp](./api-cli-mcp.md)), or the web app's search for the marker, shows the card. `app cards/updateCardField '{"cardId":"<id>","field":"delete"}'` answers 200 `null` and the card is in Trash. Save to `$E/app-write.txt`.
- **Signed out.** Without the `Authorization` header: `auth/getAuthMode` answers 200; `auth/getCurrentUser` answers 200 `null`; `cards/createCard` answers 401 `{"code":"UNAUTHENTICATED",…,"data":{"code":"UNAUTHENTICATED",…}}`. With `Authorization: Bearer aaa.bbb.ccc`, the same.
- **Errors.** `app cards/getCard` (no `id`) answers 400 `INVALID_INPUT` naming the missing field; `app admin/deleteEverything` answers 404; `curl -i "$SITE/app/cards/trashCount"` (GET) answers 405 with `Allow: POST, OPTIONS`; `curl -i -X OPTIONS "$SITE/app/cards/trashCount" -H "Origin: $(jq -r .urls.appOrigin .agents/.state/stack.json)" -H "Access-Control-Request-Method: POST"` answers 204 with `Access-Control-Allow-Origin: *`. Save to `$E/app-errors.txt`.
- **Edge proxy.** On a local stack (`bun run dev --local --detach`), run `api-key.ts session` again (it signs in to the stack's WorkOS emulator) and repeat **Parity** with `SITE` set to `http://localhost:<coreWorker port>/api` (`ports.coreWorker` in `.agents/.state/stack.json`): the same bodies. A request there with a bearer is never answered 429 by the edge.
- **Moved account.** Only on a local stack (`bun run dev --local --detach`); never mark a real account. With the stack's dev account (`teakUserId` from `bunx convex data users` in `packages/convex`), run `bunx convex run accountMove:setMovedToCloudflare '{"teakUserId":"<id>","moved":true}'`. `app auth/getCurrentUser` and `app cards/createCard '{"content":"verify-<run-id> moved"}'` answer 403 `{"code":"UPDATE_REQUIRED","error":"This version of Teak can no longer sync…"}` and no card with the marker exists; `curl -sS "$SITE/v1/me" -H "Authorization: Bearer <api key>"` answers 403 `FORBIDDEN`. Old build: from a worktree at `v1.0.97`, `./gradlew :app:assembleDebug`, uninstall Teak Dev, install that APK, sign it in with this checkout's `apps/android/scripts/e2e-session.ts`, mark the run's `e2e-android-…` account: after a relaunch, Home shows "Couldn't load cards" with the message; a new note answers "Couldn't save". Finish with `"moved":false`: the calls answer 200 again. Save to `$E/moved-account.txt`.
- **Old builds.** Only on a local stack (`bun run --cwd packages/tests e2e:stack`). From `packages/convex`: `env -u CONVEX_DEPLOY_KEY CONVEX_AGENT_MODE=anonymous bunx convex env set OLD_BUILDS_MUST_UPDATE true`. Build an old APK from a worktree at `v1.0.92`, `v1.0.93` or `v1.0.97` (`JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ./gradlew :app:assembleDebug`), uninstall Teak Dev, install it, sign it in with this checkout's `apps/android/scripts/e2e-session.ts` (if its last `monkey` step fails, `adb shell am start -n com.praveenjuge.teak.debug/com.praveenjuge.teak.MainActivity`): Home shows "Couldn't load cards" with "This version of Teak can no longer sync. Update Teak from the App Store or Google Play to keep using it." `… env remove OLD_BUILDS_MUST_UPDATE` and relaunch: Home loads. With the switch on, `bunx e2e run src/journey/01-signup.e2e.ts` (from `packages/tests`) still passes and `bunx convex data appApiSessions` lists the web's sessions. Save screenshots to `$E/old-builds-<version>.png`.
- **Clients through the edge.** On a local stack (`bun run dev --local --detach`), sign in to the web app and open the library. The browser's network log (`read_network_requests`, or DevTools) shows every `/app/...` call on `http://localhost:<coreWorker port>/api/app/...` and none on the Convex site port (`ports.convexSite`); the page's `Content-Security-Policy` header lists that origin in `connect-src`. `.agents/.state/stack.log` shows the Core Worker's `POST /api/app/...` lines, including the server-side seeds before the first paint. Native: launch the app with `apps/android/scripts/e2e-session.ts` or `apps/apple/scripts/e2e-session.ts` (their [android](./android.md) and [apple](./apple.md) recipes) and the same log shows its `POST /api/app/...` calls. Release builds: `BuildConfig.APP_API_URL` in the release APK and `TeakAppAPIURL` in a Release build's `Info.plist` are `https://teakvault.com/api`. Save to `$E/clients-edge.txt`.

## Gotchas

- The routes exist only where this checkout's backend is pushed; on a deployment without them every path answers "No matching routes found".
- Bodies are Convex's JSON: a 64-bit integer is `{"$integer": "<base64>"}`, bytes `{"$bytes": "<base64>"}`. An empty body is `{}`.
- Session tokens last 15 minutes; an expired one is treated as signed out (200 `null` from `getCurrentUser`, 401 on writes), not as an error.
- `scripts/repo/app-api.test.ts` fails when an app calls a function the list lacks, or the committed `openapi.json` is stale; regenerate it with `bun --no-env-file run scripts/app-api/openapi.ts`.
