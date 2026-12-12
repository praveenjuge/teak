/**
 * Prints the launch environment that signs the app in to this checkout's
 * running E2E stack as a fresh emulator account:
 *   bun --no-env-file run apps/apple/scripts/e2e-session.ts
 * With `--runner-env`, prints the stack's URLs as shell exports for
 * apps/apple/scripts/ui-tests.sh instead.
 */

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { EMULATOR_CLIENT_ID } from "../../../scripts/dev/local-stack/config.ts";
import {
  type E2eSession,
  type E2eUrls,
  e2eUrls,
  loadE2eStack,
  makeSession,
} from "../../../scripts/lib/e2e-session.ts";

export { loopbackUrl } from "../../../scripts/lib/e2e-session.ts";

export const launchEnvironment = (session: E2eSession) => ({
  TeakAppAPIURL: session.urls.edgeApiUrl,
  TeakWorkOSURL: session.urls.emulatorOrigin,
  TeakWebURL: session.urls.appOrigin,
  TeakEnvironment: "e2e",
  TEAK_UI_TEST_CLIENT_ID: EMULATOR_CLIENT_ID,
  TEAK_UI_TEST_SESSION: Buffer.from(JSON.stringify(session.response)).toString(
    "base64"
  ),
});

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The XCUITest runner's environment: the stack's URLs, as shell exports. The
 * app calls the app API through the stack's edge proxy, as release builds do.
 */
export const runnerExports = (
  urls: Pick<E2eUrls, "appOrigin" | "edgeApiUrl" | "emulatorOrigin">
): string =>
  [
    ["TEST_RUNNER_TEAK_E2E_APP_API_URL", urls.edgeApiUrl],
    ["TEST_RUNNER_TEAK_E2E_EMULATOR_URL", urls.emulatorOrigin],
    ["TEST_RUNNER_TEAK_E2E_WEB_URL", urls.appOrigin],
  ]
    .map(([name, value]) => `export ${name}=${shellQuote(value)}`)
    .join("\n");

if (import.meta.main) {
  const launch = Effect.gen(function* () {
    if (process.argv.includes("--runner-env")) {
      const exports = yield* Effect.try({
        try: () => runnerExports(e2eUrls(loadE2eStack())),
        catch: (cause) =>
          cause instanceof Error ? cause.message : String(cause),
      });
      console.log(exports);
      return;
    }
    const session = yield* makeSession("apple");
    for (const [key, value] of Object.entries(launchEnvironment(session))) {
      console.log(`${key}=${value}`);
    }
  });
  await Effect.runPromise(
    launch.pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error(typeof error === "string" ? error : error.message);
          process.exitCode = 1;
        })
      )
    )
  );
}
