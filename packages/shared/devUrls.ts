export const DEFAULT_TEAK_DEV_APP_URL = "http://localhost:3000";
export const DEFAULT_TEAK_DEV_DOCS_URL = "http://localhost:3001";

export interface DevUrlEnv {
  TEAK_DEV_API_URL?: unknown;
  TEAK_DEV_APP_URL?: unknown;
  TEAK_DEV_DOCS_URL?: unknown;
  [key: string]: unknown;
}

const normalizeBaseUrl = (
  label: string,
  rawUrl: string,
  { keepPath = false } = {}
): string => {
  let parsedUrl: URL;

  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label}`);
  }

  if (!keepPath) {
    parsedUrl.pathname = "";
  }
  parsedUrl.search = "";
  parsedUrl.hash = "";

  return parsedUrl.toString().replace(/\/$/, "");
};

const resolveDevUrl = (
  envValue: unknown,
  fallback: string,
  label: string
): string => {
  const resolved = typeof envValue === "string" ? envValue.trim() : "";
  const baseUrl = resolved || fallback;
  return normalizeBaseUrl(label, baseUrl);
};

export const resolveTeakDevAppUrl = (env: DevUrlEnv = {}): string =>
  resolveDevUrl(
    env.TEAK_DEV_APP_URL,
    DEFAULT_TEAK_DEV_APP_URL,
    "TEAK_DEV_APP_URL"
  );

/**
 * A development API base set in `TEAK_DEV_API_URL`, if any, path included,
 * like `http://localhost:4102/api`. There is no default: each checkout's
 * local Core Worker has its own port.
 */
export const resolveTeakDevApiUrl = (
  env: DevUrlEnv = {}
): string | undefined =>
  typeof env.TEAK_DEV_API_URL === "string" && env.TEAK_DEV_API_URL.trim()
    ? normalizeBaseUrl("TEAK_DEV_API_URL", env.TEAK_DEV_API_URL.trim(), {
        keepPath: true,
      })
    : undefined;

export const resolveTeakDevDocsUrl = (env: DevUrlEnv = {}): string =>
  resolveDevUrl(
    env.TEAK_DEV_DOCS_URL,
    DEFAULT_TEAK_DEV_DOCS_URL,
    "TEAK_DEV_DOCS_URL"
  );
