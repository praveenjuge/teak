/**
 * Where the extension calls the Teak API, `VITE_PUBLIC_API_URL`: production
 * builds use https://teakvault.com/api, the edge proxy that answers and
 * rate-limits at Cloudflare; development builds use the local stack's.
 */
export const getApiUrl = (): string => {
  const url = import.meta.env.VITE_PUBLIC_API_URL?.trim();
  if (!url) {
    throw new Error("Missing VITE_PUBLIC_API_URL in extension runtime");
  }
  return url;
};

export const missingBuildEnvError = (
  env: Record<string, string | undefined>
): string | null =>
  env.VITE_PUBLIC_API_URL?.trim()
    ? null
    : "VITE_PUBLIC_API_URL is not set, so this extension build couldn't reach Teak. Run 'bun run setup --target extension' (or export the variable), then build again.";

// eslint-disable-next-line @typescript-eslint/no-inferrable-types -- as `false` alone, the check below would never read the token.
export const FIREFOX_SENDS_TELEMETRY: boolean = false;

export const getPostHogProjectToken = (): string | undefined =>
  import.meta.env.BROWSER === "firefox" && !FIREFOX_SENDS_TELEMETRY
    ? undefined
    : import.meta.env.WXT_POSTHOG_PROJECT_TOKEN?.trim() || undefined;
