import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { backendWorkerOrigin } from "@teak/scripts/dev/local-stack/config";
import {
  PRODUCTION_APP_URL,
  PRODUCTION_SITE_URL,
} from "@teak/scripts/dev/production-surfaces";
import { MAIN_SITE_URL } from "@teak/scripts/dev/worktree-env";
import {
  readStackState,
  type StackState,
  type StackUrls,
} from "@teak/scripts/lib/stack-state";
import { appUrlOn } from "@teak/shared/web/webRoutes";

type E2eUrls = StackUrls;

// Hermetic suites (TEAK_E2E_HERMETIC=1) route every request themselves. Their
// origins are on a reserved TLD that no real server answers, so they never
// reach a running stack, and are HTTPS because e2e opens plain HTTP only on
// loopback hosts.
export const FIXTURE_URLS: E2eUrls = {
  appOrigin: "https://app.teak-fixture.test",
  apiOrigin: "https://api.teak-fixture.test",
  emulatorOrigin: "https://workos.teak-fixture.test",
};

export const resolveStackUrls = (
  state: StackState | null,
  hermetic: boolean
): E2eUrls => {
  if (hermetic) {
    return FIXTURE_URLS;
  }
  if (!state) {
    throw new Error(
      "No local stack is running for this checkout. Start one with `bun run --cwd e2e e2e:stack`."
    );
  }
  if (state.mode !== "e2e") {
    throw new Error(
      "This checkout runs the dev stack, whose vault is kept between runs. Stop it with `bun run dev --stop`, then start the E2E stack with `bun run --cwd e2e e2e:stack`."
    );
  }
  return state.urls;
};

// e2e loads this file under Node, so the root comes from import.meta.url.
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The web app's URL on the stack: its origin plus /app. */
export const stackAppUrl = (): string =>
  appUrlOn(readStackState(ROOT)?.urls.appOrigin ?? MAIN_SITE_URL);

export const stackMode = () => readStackState(ROOT)?.mode;

export const backendWorkerUrl = (): string => {
  const ports = readStackState(ROOT)?.ports;
  if (!ports) {
    throw new Error("No local stack is running for this checkout.");
  }
  return backendWorkerOrigin(ports);
};

let urls: E2eUrls | undefined;
const current = () => {
  urls ??= resolveStackUrls(
    readStackState(ROOT),
    process.env.TEAK_E2E_HERMETIC === "1"
  );
  return urls;
};

/** Where the pages under test are served, or null for the published site. */
export const testedOrigin = (): string | null =>
  process.env.TEAK_E2E_HERMETIC === "1" || readStackState(ROOT)
    ? new URL(env.appUrl).origin
    : null;

export const env = {
  /** The web app's URL, /app included, such as `http://localhost:3000/app`. */
  get appUrl() {
    return appUrlOn(current().appOrigin);
  },
  get apiUrl() {
    return current().apiOrigin;
  },
  get mcpUrl() {
    return `${current().apiOrigin}/mcp`;
  },
  get emulatorUrl() {
    return current().emulatorOrigin;
  },
};

export const published = {
  siteUrl: PRODUCTION_SITE_URL,
  appUrl: PRODUCTION_APP_URL,
  apiUrl: `${PRODUCTION_SITE_URL}/api`,
  mcpUrl: `${PRODUCTION_SITE_URL}/mcp`,
};

export const E2E_PASSWORD = "teak-e2e-Password-1!";

// RFC 2606 reserves example.org, so no real person owns these addresses.
export const uniqueEmail = (label = "primary") =>
  `e2e-${label}-${Date.now()}-${randomBytes(3).toString("hex")}@example.org`;
