import type { StackUrls } from "../../lib/stack-state.ts";
import type { WorktreePorts } from "../worktree-env.ts";

export type StackPorts = Pick<
  WorktreePorts,
  | "emulator"
  | "emulatorUpstream"
  | "coreWorker"
  | "coreWorkerInspector"
  | "teakApi"
  | "teakApiInspector"
  | "web"
>;

export const EMULATOR_CLIENT_ID = "client_01TEAKE2EEMULATOR";
export const EMULATOR_API_KEY = "sk_test_default";
export const E2E_EMAIL_INBOUND_SIGNING_SECRET =
  "teak-e2e-email-inbound-signing-secret-local-only-0001";
export const EMULATOR_COOKIE_PASSWORD =
  "teak-e2e-emulator-cookie-password-0001";

export const coreWorkerOrigin = (ports: Pick<StackPorts, "coreWorker">) =>
  `http://127.0.0.1:${ports.coreWorker}`;

/** teak-api in workerd: the backend every client of the stack calls. */
export const teakApiOrigin = (ports: Pick<StackPorts, "teakApi">) =>
  `http://127.0.0.1:${ports.teakApi}`;

/**
 * The local Core Worker's edge proxy, where the native apps call the app API
 * as they do teakvault.com/api. It forwards to teak-api, and answers on the
 * web app's host name (its API_PUBLIC_HOST), so it is reached as `localhost`.
 */
export const edgeApiUrl = (ports: Pick<StackPorts, "coreWorker">) =>
  `http://localhost:${ports.coreWorker}/api`;

export const stackUrls = (ports: StackPorts): Required<StackUrls> => ({
  appOrigin: `http://localhost:${ports.web}`,
  apiOrigin: teakApiOrigin(ports),
  emulatorOrigin: `http://localhost:${ports.emulator}`,
});

// The web app's settings. The stack passes them as process environment,
// which vite.config.ts and (with CLOUDFLARE_INCLUDE_PROCESS_ENV) the Worker
// prefer over apps/web/.env.local, so the stack never rewrites that file.
// AuthKit reads WORKOS_API_* to reach a WorkOS API other than api.workos.com.
export const emulatorWebEnv = (ports: StackPorts) => {
  const urls = stackUrls(ports);
  return {
    VITE_PUBLIC_API_URL: urls.apiOrigin,
    // Blank over any Convex URL an env file still has (Vite lets the
    // process environment win), so the app knows only the local stack.
    VITE_PUBLIC_CONVEX_URL: "",
    VITE_PUBLIC_CONVEX_SITE_URL: "",
    VITE_PUBLIC_FILES_BASE: coreWorkerOrigin(ports),
    VITE_PUBLIC_WORKOS_REDIRECT_URI: `${urls.appOrigin}/callback`,
    WORKOS_CLIENT_ID: EMULATOR_CLIENT_ID,
    WORKOS_COOKIE_PASSWORD: EMULATOR_COOKIE_PASSWORD,
    WORKOS_API_HOSTNAME: "localhost",
    WORKOS_API_PORT: String(ports.emulator),
    WORKOS_API_HTTPS: "false",
    CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
  };
};

export const emulatorSeed = () => ({
  // Teak's WorkOS environment adds the address, its verification and the
  // name to session tokens with a JWT template, and the backend requires
  // `email_verified: true`.
  jwtTemplate: {
    content:
      '{"email": {{ user.email }}, "email_verified": {{ user.email_verified }}, "name": {{ user.name }}, "first_name": {{ user.first_name }}, "last_name": {{ user.last_name }}}',
  },
});
