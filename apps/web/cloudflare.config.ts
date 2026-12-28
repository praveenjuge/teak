import { bindings, defineConfig } from "cf/config";

// teakvault.com: the web app at /app and the site (apps/docs, copied into the
// static assets) everywhere else. The backend's routes run before this Worker's
// custom domain. Workers Builds deploys main with `cf deploy --prebuilt
// --force`: without --force any dashboard difference, even a renamed binding,
// aborts the unattended deploy.
//
// The mode picks the backend that `BACKEND` binds to:
//
// - `production` and `self-host`: the deployed `teak-backend`.
// - `development` (`vite dev` and the E2E stack's build): `teak-backend-local`,
//   found in this checkout's dev registry (CLOUDFLARE_DEV_REGISTRY_PATH).
const BACKEND_WORKERS: Record<string, string> = {
  development: "teak-backend-local",
  "self-host": "teak-backend",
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
    name: "teak-frontend",
    entrypoint: "src/server.ts",
    // Node.js compatibility is on by default from 2026-08-04.
    compatibilityDate: "2026-11-19",
    // A fetch to this Worker's own zone goes through Cloudflare's front door
    // like any visitor's, not straight to the zone's origin.
    compatibilityFlags: ["global_fetch_strictly_public"],
    workersDev: false,
    // Off; `cf deploy --force` applies this over the dashboard setting.
    previewUrls: false,
    // /app/assets goes through the Worker, so a file this deploy doesn't have
    // is a 404 no browser keeps (src/server/missingAsset.ts). The site is
    // served without it. Zone rules (.agents/runbooks/operations.md "Rules set
    // outside the repository") send a page asked for as Markdown to /__markdown
    // and redirect the old app.teakvault.com.
    assets: {
      htmlHandling: "drop-trailing-slash",
      notFoundHandling: "404-page",
      runWorkerFirst: [
        "/app",
        "/app/*",
        "/__markdown/*",
        "!/app/icons/*",
        "!/app/platform-icons/*",
        "!/app/sw.js",
        "!/app/manifest.webmanifest",
        "!/app/favicon.ico",
        "!/app/icon.svg",
        "!/app/apple-icon.png",
        "!/app/opengraph-image.png",
      ],
    },
    // Logs, traces and Issues for every request the Worker handles; static
    // files never run it. Traffic is low enough to keep everything.
    observability: {
      enabled: true,
      logs: { headSamplingRate: 1, invocationLogs: true },
      traces: { enabled: true, headSamplingRate: 1 },
      issues: { enabled: true },
    },
    env: {
      VITE_PUBLIC_WORKOS_REDIRECT_URI: bindings.secret(),
      WORKOS_CLIENT_ID: bindings.secret(),
      WORKOS_COOKIE_PASSWORD: bindings.secret(),
      // A page's server render reads `/v1` as the visitor over this binding,
      // without the request leaving Cloudflare. Its `WebReads` entrypoint skips
      // the public edge's per-request work. Browsers still call the public URL.
      BACKEND: bindings.worker({
        worker: BACKEND_WORKERS[mode ?? ""] ?? "teak-backend",
        exportName: "WebReads",
      }),
      CF_VERSION_METADATA: bindings.versionMetadata(),
      ASSETS: bindings.assets(),
      ...(mode === "development" ? localWorkosApi() : {}),
    },
  },
}));
