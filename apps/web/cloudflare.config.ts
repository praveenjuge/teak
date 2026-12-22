import { bindings, defineConfig } from "cf/config";
import { SITE_STATIC_PATHS } from "./src/server/site/staticPaths.ts";

// teakvault.com: the web app at /app and the site (apps/docs, copied into the
// static assets by `bun run build`) everywhere else, plus the old
// app.teakvault.com (src/lib/legacyHost.ts). The Core Worker's routes
// (/api, /mcp, two /.well-known files) run before this Worker's custom
// domain. Workers Builds builds it from main (`bun run build`, which builds
// the site, then runs Vite with the Cloudflare plugin) and deploys the Build
// Output in .cloudflare/output with `bun run deploy` (`cf deploy --prebuilt
// --force`: this file is the source of truth, and without --force any
// dashboard difference, even a renamed binding, aborts the unattended deploy).
//
// The mode picks the Core Worker that `BACKEND` binds to:
// - `production` (`vite build`): the deployed `teak-backend`.
// - `development` (`vite dev`, and the E2E stack's `vite build --mode
//   development`): the local stack's Core Worker, `teak-backend-local`, found in
//   this checkout's dev registry (CLOUDFLARE_DEV_REGISTRY_PATH).
// - `self-host` (`vite build --mode self-host`): `teak-backend`
//   (apps/core-worker/self-host).
const CORE_WORKERS: Record<string, string> = {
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
    // The Worker runs first everywhere but on the app's own static files and
    // the site's (SITE_STATIC_PATHS): site pages answer `Accept:
    // text/markdown` with their Markdown twin (src/server/site), and the old
    // app.teakvault.com redirects. /app/assets goes through it too, so a file
    // this deploy doesn't have is a 404 no browser keeps
    // (src/server/missingAsset.ts). Site pages keep their trailing-slash
    // handling and 404 page.
    assets: {
      htmlHandling: "drop-trailing-slash",
      notFoundHandling: "404-page",
      runWorkerFirst: [
        "/*",
        "!/app/icons/*",
        "!/app/platform-icons/*",
        "!/app/sw.js",
        "!/app/manifest.webmanifest",
        "!/app/favicon.ico",
        "!/app/icon.svg",
        "!/app/apple-icon.png",
        "!/app/opengraph-image.png",
        ...SITE_STATIC_PATHS.map((pattern) => `!${pattern}`),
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
      // A page's server render reads the app API (`/v1`) as the visitor over
      // this binding to the Core Worker, which serves the API's public URL
      // (VITE_PUBLIC_API_URL) without the request leaving Cloudflare.
      // Browsers still call that URL themselves.
      // Its `WebReads` entrypoint takes a page's `/v1` reads straight to the
      // backend, without the public edge's per-request work.
      BACKEND: bindings.worker({
        worker: CORE_WORKERS[mode ?? ""] ?? "teak-backend",
        exportName: "WebReads",
      }),
      CF_VERSION_METADATA: bindings.versionMetadata(),
      ASSETS: bindings.assets(),
      ...(mode === "development" ? localWorkosApi() : {}),
    },
  },
}));
