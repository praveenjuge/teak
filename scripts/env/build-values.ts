/**
 * The values Teak's Workers don't declare themselves. Each Worker lists its
 * secrets under `secrets.required` in its Wrangler config: a deploy fails
 * while one is missing, and `wrangler types` writes them into its `Env`.
 * What's left are GitHub Actions secrets and the values builds inline;
 * `build-values.test.ts` fails when the repository uses one that isn't
 * listed here, or stops using one that is.
 */

/** GitHub Actions secrets the workflows read (`secrets.<NAME>`). */
export const GITHUB_SECRETS: Record<string, string> = {
  AMO_JWT_ISSUER:
    "addons.mozilla.org API key (JWT issuer) that submits the Firefox extension; web-ext's WEB_EXT_API_KEY.",
  AMO_JWT_SECRET:
    "addons.mozilla.org API secret paired with AMO_JWT_ISSUER; web-ext's WEB_EXT_API_SECRET.",
  ANDROID_UPLOAD_KEYSTORE_BASE64:
    "The Android upload keystore (teak-upload.jks), base64-encoded; Android Release signs the Play bundle with it.",
  ANDROID_UPLOAD_KEYSTORE_PASSWORD:
    "Password of the Android upload keystore; it covers the PKCS12 store and its key.",
  APPLE_API_ISSUER: "App Store Connect API issuer for Apple releases.",
  APPLE_API_KEY_ID: "App Store Connect API key ID for Apple releases.",
  APPLE_API_KEY_P8:
    "App Store Connect API private key (.p8) for Apple releases.",
  APPLE_CERTIFICATE_PASSWORD: "Password of the Apple distribution certificate.",
  APPLE_DISTRIBUTION_PRIVATE_KEY_BASE64:
    "The Apple distribution certificate's private key, base64-encoded.",
  CHROME_CLIENT_ID: "Chrome Web Store API OAuth client ID.",
  CHROME_CLIENT_SECRET: "Chrome Web Store API OAuth client secret.",
  CHROME_EXTENSION_ID: "The extension's Chrome Web Store item ID.",
  CHROME_PUBLISHER_ID: "Teak's Chrome Web Store publisher ID.",
  CHROME_REFRESH_TOKEN: "Chrome Web Store API OAuth refresh token.",
  GITHUB_TOKEN: "The workflow's own token, provided by GitHub.",
  MCP_PRIVATE_KEY:
    "Hex seed of the Ed25519 key whose public half is the teakvault.com MCP TXT record; npm Release's mcp-registry job logs in with it.",
  PLAY_SERVICE_ACCOUNT_JSON:
    "JSON key of the teak-play-publisher service account; Android Release publishes to Google Play with it.",
  POSTHOG_CLI_API_KEY:
    "PostHog personal API key (error tracking write) for posthog-cli symbol uploads; uploads are skipped when unset.",
  POSTHOG_CLI_PROJECT_ID: "PostHog project ID paired with POSTHOG_CLI_API_KEY.",
  POSTHOG_PROJECT_TOKEN:
    "Public PostHog project token that release workflows bake into the Apple app and the extension.",
  TEAK_PLUGIN_DEPLOY_KEY:
    "Private half of a write deploy key on praveenjuge/teak-plugin only; Claude Plugin Sync pushes there with it.",
  TEAK_SMOKE_EMAIL:
    "Email of the live app's test account; Production smoke signs in with it once the repository variable PRODUCTION_SMOKE is on.",
  TEAK_SMOKE_PASSWORD: "Password paired with TEAK_SMOKE_EMAIL.",
};

/**
 * Values a build inlines into the web app or the extension
 * (`import.meta.env.<NAME>` or `process.env.<NAME>` in their source). Teak's
 * own web build gets them from the teak-frontend Workers Builds variables; the
 * local stack hands them to `bun run dev`.
 */
export const APP_BUILD_VALUES: Record<string, string> = {
  VITE_PUBLIC_API_URL:
    "Where the web app and extension call the API: https://teakvault.com/api for Teak's own builds.",
  VITE_PUBLIC_APP_VERSION: "Inlined by vite.config.ts from package.json.",
  VITE_PUBLIC_COMMIT_SHA:
    "Inlined by vite.config.ts from WORKERS_CI_COMMIT_SHA, GITHUB_SHA or GIT_SHA.",
  VITE_PUBLIC_DEVTOOLS_URL:
    "Set by `bun run dev` only: its Effect DevTools relay on this machine (TEAK_DEVTOOLS=0 leaves it unset). Development builds only.",
  VITE_PUBLIC_FILES_BASE:
    "The backend's FILES_BASE, for the web CSP. Optional; Teak's own files origin always applies.",
  VITE_PUBLIC_POSTHOG_PROJECT_TOKEN:
    "Public PostHog project token; vite.config.ts inlines it only when TEAK_ANALYTICS_ENABLED is true.",
  VITE_PUBLIC_WORKOS_REDIRECT_URI:
    "The app origin + /app/callback, registered in WorkOS; also a teak-frontend runtime secret.",
  WXT_POSTHOG_PROJECT_TOKEN:
    "Public PostHog project token for the extension; only Extension Release sets it.",
};
