/**
 * Which of a page's `Link` hints go in its response headers. Cloudflare
 * turns a page's `preload` and `preconnect` headers into 103 Early Hints for
 * the next visit, so the browser starts on them while the Worker still
 * renders the page (it waits on the vault's answer).
 *
 * TanStack Start lists the page's scripts as `modulepreload`, which Early
 * Hints doesn't carry. The few large chunks every page loads (React, Effect,
 * the UI libraries and the app's entry, vite.config.ts `codeSplitting`) are
 * sent as `preload` with `as=script` and `crossorigin`, which the module
 * scripts then reuse; the rest wait for the HTML as before.
 */

export interface LinkHint {
  readonly as?: string;
  readonly crossOrigin?: string;
  readonly href: string;
  readonly rel: string;
}

const EARLY_SCRIPT = /\/app\/assets\/(react|effect|ui|index)-[\w-]+\.js$/;

export const isEarlyScript = (href: string): boolean => EARLY_SCRIPT.test(href);

export const keepsLinkHint = ({ hint }: { hint: LinkHint }): boolean =>
  hint.rel === "preload" ||
  hint.rel === "preconnect" ||
  (hint.rel === "modulepreload" && isEarlyScript(hint.href));

/**
 * Rewrites the `Link` header in place: each kept `modulepreload` becomes a
 * `preload` of a CORS script, the only script hint Early Hints sends.
 */
export const sendScriptsAsEarlyHints = (headers: Headers): void => {
  const link = headers.get("Link");
  if (!link?.includes("rel=modulepreload")) {
    return;
  }
  headers.set(
    "Link",
    link
      .split(LINK_ENTRY_SEPARATOR)
      .map((entry) =>
        entry.includes("rel=modulepreload")
          ? `${entry.slice(0, entry.indexOf(">") + 1)}; rel=preload; as=script; crossorigin`
          : entry
      )
      .join(", ")
  );
};

// Link values are `<url>; params`, joined by commas.
const LINK_ENTRY_SEPARATOR = /,\s*(?=<)/;
