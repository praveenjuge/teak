import type { StackUrls } from "../../lib/stack-state.ts";
import type { WorktreePorts } from "../worktree-env.ts";

export type StackPorts = Pick<
  WorktreePorts,
  "emulator" | "emulatorUpstream" | "coreWorker" | "coreWorkerInspector" | "web"
>;

export const EMULATOR_CLIENT_ID = "client_01TEAKE2EEMULATOR";
export const EMULATOR_API_KEY = "sk_test_default";
export const EMULATOR_COOKIE_PASSWORD =
  "teak-e2e-emulator-cookie-password-0001";

export const coreWorkerOrigin = (ports: Pick<StackPorts, "coreWorker">) =>
  `http://127.0.0.1:${ports.coreWorker}`;

/**
 * The API every client of the stack calls: the local Core Worker's edge
 * proxy, as teakvault.com/api. It answers on the web app's host name (its
 * API_PUBLIC_HOST), so it is reached as `localhost`.
 */
export const edgeApiUrl = (ports: Pick<StackPorts, "coreWorker">) =>
  `http://localhost:${ports.coreWorker}/api`;

/**
 * `TEAK_DEV_PUBLIC_URL`'s origin: an https URL that forwards to this
 * checkout's web port, such as an Amp orb portal. Anything else is refused.
 */
export const devPublicOrigin = (value: string | undefined) => {
  if (!value) {
    return;
  }
  const url = new URL(value);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search) {
    throw new Error(
      "TEAK_DEV_PUBLIC_URL must be an https origin, such as https://example.onamp.dev"
    );
  }
  return url.origin;
};

/**
 * With a public origin, the browser reaches everything there: Vite proxies
 * the API, the files and the emulator's sign-in to this machine
 * (apps/web/vite.config.ts). Scripts keep calling the local API.
 */
export const stackUrls = (
  ports: StackPorts,
  publicOrigin?: string
): Required<StackUrls> => ({
  appOrigin: publicOrigin ?? `http://localhost:${ports.web}`,
  apiOrigin: edgeApiUrl(ports),
  emulatorOrigin: `http://localhost:${ports.emulator}`,
});

// The web app's settings. The stack passes them as process environment,
// which vite.config.ts and the Cloudflare plugin (the Worker's secrets, and
// WORKOS_API_* in development mode: apps/web/cloudflare.config.ts) prefer
// over apps/web/.env.local, so the stack never rewrites that file. AuthKit
// reads WORKOS_API_* to reach a WorkOS API other than api.workos.com.
export const emulatorWebEnv = (ports: StackPorts, publicOrigin?: string) => {
  const urls = stackUrls(ports, publicOrigin);
  const common = {
    VITE_PUBLIC_WORKOS_REDIRECT_URI: `${urls.appOrigin}/callback`,
    WORKOS_CLIENT_ID: EMULATOR_CLIENT_ID,
    WORKOS_COOKIE_PASSWORD: EMULATOR_COOKIE_PASSWORD,
  };
  if (publicOrigin) {
    return {
      ...common,
      VITE_PUBLIC_API_URL: `${publicOrigin}/api`,
      VITE_PUBLIC_FILES_BASE: publicOrigin,
      WORKOS_API_HOSTNAME: new URL(publicOrigin).hostname,
      WORKOS_API_PORT: "443",
      WORKOS_API_HTTPS: "true",
      TEAK_DEV_PUBLIC_URL: publicOrigin,
      TEAK_DEV_CORE_WORKER_PORT: String(ports.coreWorker),
      TEAK_DEV_EMULATOR_PORT: String(ports.emulator),
    };
  }
  return {
    ...common,
    VITE_PUBLIC_API_URL: urls.apiOrigin,
    VITE_PUBLIC_FILES_BASE: coreWorkerOrigin(ports),
    WORKOS_API_HOSTNAME: "localhost",
    WORKOS_API_PORT: String(ports.emulator),
    WORKOS_API_HTTPS: "false",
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
