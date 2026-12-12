import { SIGN_IN_ROUTES } from "./authUrls";
import { trimTrailingSlashes } from "./routePath";

// Control characters (including tab/newline) and backslashes can be normalized
// by URL parsing/navigation into a different host, so reject them outright.
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control-char rejection
const UNSAFE_CHARS = /[\u0000-\u001F\u007F\\]/;

const SENTINEL_ORIGIN = "https://teak.internal";

export function getSafeNextPath(
  rawNext: string | null | undefined
): string | null {
  if (!rawNext) {
    return null;
  }

  if (!rawNext.startsWith("/") || rawNext.startsWith("//")) {
    return null;
  }

  if (UNSAFE_CHARS.test(rawNext)) {
    return null;
  }

  if (!URL.canParse(rawNext, SENTINEL_ORIGIN)) {
    return null;
  }
  const parsed = new URL(rawNext, SENTINEL_ORIGIN);

  // Dot segments normalize away after the raw check above: `/.//evil.com`
  // parses to the pathname `//evil.com`, which a redirect reads as a host.
  if (parsed.origin !== SENTINEL_ORIGIN || parsed.pathname.startsWith("//")) {
    return null;
  }

  if (SIGN_IN_ROUTES.has(trimTrailingSlashes(parsed.pathname))) {
    return null;
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
