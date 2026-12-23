import { EMULATOR_CLIENT_ID } from "../../../scripts/dev/local-stack/config.ts";
import {
  createSession,
  type E2eSession,
  type E2eUrls,
  e2eUrls,
  loadE2eStack,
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

const main = async () => {
  if (process.argv.includes("--runner-env")) {
    console.log(runnerExports(e2eUrls(loadE2eStack())));
    return;
  }
  const session = await createSession("apple");
  for (const [key, value] of Object.entries(launchEnvironment(session))) {
    console.log(`${key}=${value}`);
  }
};

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
