import { TEAK_FILES_ORIGIN } from "@teak/shared/filesOrigins";

export type PublicEnvironment = "development" | "production" | "test";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A self-hosted deployment's files host; Teak's own when unset. */
const readFilesBase = (): string | undefined =>
  import.meta.env.VITE_PUBLIC_FILES_BASE;

/**
 * The origin of a configured URL the page may talk to: https, or plain http
 * on this machine in development and test (the local stack).
 */
export const configuredOrigin = (
  value: string | undefined,
  environment: PublicEnvironment | undefined
): string | null => {
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) {
      return null;
    }
    if (url.protocol === "https:") {
      return url.origin;
    }
    return (environment === "development" || environment === "test") &&
      url.protocol === "http:" &&
      LOOPBACK_HOSTS.has(url.hostname)
      ? url.origin
      : null;
  } catch {
    return null;
  }
};

/**
 * Every origin card files load from, the one in use first: a self-hosted
 * deployment's or the local stack's files host, then Teak's own.
 */
export const filesOrigins = (
  environment: PublicEnvironment | undefined = process.env.NODE_ENV
): string[] => [
  ...new Set(
    [configuredOrigin(readFilesBase(), environment), TEAK_FILES_ORIGIN].filter(
      (origin): origin is string => origin !== null
    )
  ),
];

/**
 * The Effect DevTools relay `bun run dev` runs on this machine
 * (`VITE_PUBLIC_DEVTOOLS_URL`), in development only.
 */
export const devToolsOrigin = (
  environment: PublicEnvironment | undefined = process.env.NODE_ENV
): string | null =>
  environment === "development"
    ? configuredOrigin(import.meta.env.VITE_PUBLIC_DEVTOOLS_URL, environment)
    : null;

/** The origin card files load from, for the page to connect to early. */
export const filesOrigin = (): string => filesOrigins()[0] ?? TEAK_FILES_ORIGIN;

/**
 * A configured base URL with `configuredOrigin`'s rules, keeping its path
 * (`https://teakvault.com/api`) without a trailing slash.
 */
const configuredBase = (
  value: string | undefined,
  environment: PublicEnvironment | undefined
): string | null => {
  const origin = configuredOrigin(value, environment);
  if (!(origin && value)) {
    return null;
  }
  const url = new URL(value.trim());
  if (url.search || url.hash) {
    return null;
  }
  return `${origin}${url.pathname.replace(/\/+$/, "")}`;
};

/**
 * Where the app API (`POST <base>/app/<module>/<name>`) lives:
 * `VITE_PUBLIC_API_URL`, the edge proxy at `https://teakvault.com/api` for
 * Teak's own app, or a checkout's local teak-api.
 */
export const appApiBase = (
  environment: PublicEnvironment | undefined = process.env.NODE_ENV
): string | null =>
  configuredBase(import.meta.env.VITE_PUBLIC_API_URL, environment);
