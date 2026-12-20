/**
 * The site's (apps/docs) static files that Cloudflare serves without running
 * this Worker (cloudflare.config.ts `runWorkerFirst`). They have a file
 * extension, so they never get a Markdown twin (markdownNegotiation.ts), and
 * waking the Worker for them only adds its start-up time. Pages, the Markdown
 * and text files agents read, and the old app.teakvault.com's redirects
 * still go through the Worker.
 *
 * Every folder in apps/docs/public, and the ones the site's build adds, is
 * listed (staticPaths.test.ts checks), so a new folder there can't wake the
 * Worker by accident.
 */
export const SITE_STATIC_PATHS = [
  // Built by Astro and Blume: hashed scripts, styles, fonts, page pictures.
  "/_astro/*",
  "/blume-assets/*",
  "/og/*",
  // apps/docs/public
  "/backgrounds/*",
  "/badges/*",
  "/emojis/*",
  "/fonts/*",
  "/home-demo/*",
  "/home-showcase/*",
  "/logos/*",
  "/platform-icons/*",
  "/apple-touch-icon.png",
  "/favicon.ico",
  "/favicon.svg",
  "/hero-image.png",
  "/icon.png",
] as const;
