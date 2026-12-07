import { useHydrated } from "@tanstack/react-router";

/**
 * The time now, for text that counts from it ("3 minutes ago", "in 2
 * hours"). Null until the page has hydrated: the server's clock reads
 * earlier than the browser's, so text it rendered wouldn't match the
 * browser's first render. Callers leave that text out until then.
 */
export function useHydratedNow(): number | null {
  return useHydrated() ? Date.now() : null;
}
