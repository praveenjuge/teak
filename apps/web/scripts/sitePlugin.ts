import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Data, Effect } from "effect";
import type { Plugin } from "vite";

// The site on teakvault.com (apps/docs, built by Blume into apps/docs/dist),
// copied into the production build's static assets, so one Worker serves the
// site and the app at /app. Both write a Cloudflare `_headers` file: the
// site's rules come first, then the app's, which only match /app/*. Other
// modes (local development, end-to-end tests, self-hosting) leave it out.
const SITE_DIST = path.resolve(import.meta.dirname, "../../docs/dist");
const HEADERS = "_headers";

class SiteNotBuilt extends Data.TaggedError("SiteNotBuilt") {
  override readonly message =
    `The site isn't built: ${SITE_DIST} has no index.html. Run \`bun run build\` in apps/docs first.`;
}

class NoOutputDirectory extends Data.TaggedError("NoOutputDirectory") {
  override readonly message = "The client build has no output directory.";
}

export function sitePlugin(mode: string): Plugin {
  return {
    name: "teak:site",
    apply: "build",
    writeBundle(options) {
      if (mode !== "production" || this.environment.name !== "client") {
        return;
      }
      return Effect.runPromise(
        Effect.gen(function* () {
          if (!existsSync(path.join(SITE_DIST, "index.html"))) {
            return yield* new SiteNotBuilt();
          }
          const outDir = options.dir;
          if (!outDir) {
            return yield* new NoOutputDirectory();
          }
          const appHeaders = path.join(outDir, HEADERS);
          const app = existsSync(appHeaders)
            ? readFileSync(appHeaders, "utf8")
            : "";
          // apps/docs/public/app only stands in for the app in the site's link
          // audit; the app itself answers /app.
          const appStandIn = path.join(SITE_DIST, "app");
          cpSync(SITE_DIST, outDir, {
            recursive: true,
            errorOnExist: false,
            force: false,
            filter: (source) =>
              source !== appStandIn &&
              !source.startsWith(`${appStandIn}${path.sep}`),
          });
          const site = readFileSync(path.join(SITE_DIST, HEADERS), "utf8");
          writeFileSync(appHeaders, `${site.trimEnd()}\n\n${app.trimStart()}`);
        })
      );
    },
  };
}
