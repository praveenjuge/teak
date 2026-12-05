import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { coreWorkerOrigin } from "@teak/scripts/dev/local-stack/config";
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

type E2eUrls = Required<Omit<StackUrls, "teakApiOrigin">>;

// Hermetic suites (auth-runtime) route every request themselves. They opt in
// with TEAK_E2E_HERMETIC=1 and get origins on a reserved TLD that no real
// server answers, so they never reach a running stack. They are HTTPS because
// e2e opens plain HTTP only on loopback hosts; routes answer every request,
// so no TLS handshake ever happens.
export const FIXTURE_URLS: E2eUrls = {
  appOrigin: "https://app.teak-fixture.test",
  apiOrigin: "https://api.teak-fixture.test",
  convexUrl: "https://convex.teak-fixture.test",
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
      "No local stack is running for this checkout. Start one with `bun run --cwd packages/tests e2e:stack`."
    );
  }
  const { emulatorOrigin } = state.urls;
  if (state.mode !== "e2e" || !emulatorOrigin) {
    throw new Error(
      "This checkout runs the dev stack, which uses the shared dev deployment. Stop it with `bun run dev --stop`, then start the E2E stack with `bun run --cwd packages/tests e2e:stack`."
    );
  }
  return { ...state.urls, emulatorOrigin };
};

// e2e loads this file under Node, so the root comes from import.meta.url.
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

export const stackAppUrl = (): string =>
  readStackState(ROOT)?.urls.appOrigin ?? MAIN_SITE_URL;

export const stackMode = () => readStackState(ROOT)?.mode;

/** The stack's backend: Convex, or teak-api (`e2e:stack --teak-api`). */
export const stackBackend = () => readStackState(ROOT)?.backend ?? "convex";

/** The local Core Worker's origin, which wrangler serves its handlers on. */
export const coreWorkerUrl = (): string => {
  const ports = readStackState(ROOT)?.ports;
  if (!ports) {
    throw new Error("No local stack is running for this checkout.");
  }
  return coreWorkerOrigin(ports);
};

let urls: E2eUrls | undefined;
const current = () => {
  urls ??= resolveStackUrls(
    readStackState(ROOT),
    process.env.TEAK_E2E_HERMETIC === "1"
  );
  return urls;
};

export const env = {
  get appUrl() {
    return current().appOrigin;
  },
  get apiUrl() {
    return current().apiOrigin;
  },
  get convexUrl() {
    return current().convexUrl;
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
