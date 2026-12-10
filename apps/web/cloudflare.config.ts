import { bindings, defineConfig } from "cf/config";

// app.teakvault.com. Workers Builds builds it from main (`bun run build`,
// which runs Vite with the Cloudflare plugin) and deploys the Build Output
// in .cloudflare/output with `bun run deploy` (`cf deploy --prebuilt`).
//
// The mode picks the Core Worker that `CORE_WORKER` binds to:
// - `production` (`vite build`): the deployed `core-worker`.
// - `development` (`vite dev`, and the E2E stack's `vite build --mode
//   development`): the local stack's Core Worker, `teak-core-local`, found in
//   this checkout's dev registry (CLOUDFLARE_DEV_REGISTRY_PATH).
// - `self-host` (`vite build --mode self-host`): `teak-core-worker`
//   (apps/core-worker/self-host).
const CORE_WORKERS: Record<string, string> = {
  development: "teak-core-local",
  "self-host": "teak-core-worker",
};

// The local stack's WorkOS emulator: AuthKit reads these to reach a WorkOS
// API other than api.workos.com. The stack sets them in the process
// environment (scripts/dev/local-stack/config.ts); only the declared
// bindings reach the Worker, so development mode passes them on.
const WORKOS_API_SETTINGS = [
  "WORKOS_API_HOSTNAME",
  "WORKOS_API_PORT",
  "WORKOS_API_HTTPS",
] as const;

const localWorkosApi = () =>
  Object.fromEntries(
    WORKOS_API_SETTINGS.flatMap((name) => {
      const value = process.env[name];
      return value ? [[name, bindings.text(value)]] : [];
    })
  );

export default defineConfig(({ mode }) => ({
  worker: {
    name: "teak-app",
    entrypoint: "src/server.ts",
    // Node.js compatibility is on by default from 2026-08-04.
    compatibilityDate: "2026-11-19",
    // A fetch to this Worker's own zone goes through Cloudflare's front door
    // like any visitor's, not straight to the zone's origin.
    compatibilityFlags: ["global_fetch_strictly_public"],
    workersDev: false,
    // Logs, traces and Issues for every request the Worker handles; static
    // files never run it. Traffic is low enough to keep everything.
    observability: {
      enabled: true,
      logs: { headSamplingRate: 1, invocationLogs: true },
      traces: { enabled: true, headSamplingRate: 1 },
      issues: { enabled: true },
    },
    env: {
      // Put with `cf workers secrets put`; a deploy fails while one is
      // missing. Locally they come from the process environment.
      VITE_PUBLIC_WORKOS_REDIRECT_URI: bindings.secret(),
      WORKOS_CLIENT_ID: bindings.secret(),
      WORKOS_COOKIE_PASSWORD: bindings.secret(),
      // A page's server render reads the app API (`/v1`) as the visitor over
      // this binding to the Core Worker, which serves the API's public URL
      // (VITE_PUBLIC_API_URL) without the request leaving Cloudflare.
      // Browsers still call that URL themselves.
      CORE_WORKER: bindings.worker({
        worker: CORE_WORKERS[mode ?? ""] ?? "core-worker",
      }),
      // Error reports name the Worker version that failed.
      CF_VERSION_METADATA: bindings.versionMetadata(),
      ...(mode === "development" ? localWorkosApi() : {}),
    },
  },
}));
