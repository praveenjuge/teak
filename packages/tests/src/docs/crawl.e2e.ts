import { Cache, Effect } from "effect";
import { runPage } from "../effect/page";
import { readDocsHtml } from "../helpers/docs-html";
import { published } from "../helpers/env";
import { expect, test } from "../helpers/test";

const urlsFromXml = (xml: string) =>
  [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);

const textAt = (url: string) =>
  Effect.promise(() => fetch(url)).pipe(
    Effect.flatMap((response) => Effect.promise(() => response.text()))
  );

test("sitemap pages and internal links resolve", () =>
  runPage(
    Effect.gen(function* () {
      const index = yield* textAt(`${published.siteUrl}/sitemap-index.xml`);
      const sitemapUrls = urlsFromXml(index);
      const pages = /<urlset[\s>]/i.test(index)
        ? sitemapUrls
        : (yield* Effect.forEach(
            sitemapUrls,
            (url) => Effect.map(textAt(url), urlsFromXml),
            { concurrency: "unbounded" }
          )).flat();
      expect(pages.length).toBeGreaterThan(0);
      // Each target is asked for once, however many pages link to it.
      const linkStatus = yield* Cache.make({
        capacity: Number.POSITIVE_INFINITY,
        lookup: (target: string) =>
          Effect.promise(() => fetch(target)).pipe(
            Effect.tap((response) =>
              Effect.promise(async () => response.body?.cancel())
            ),
            Effect.map((response) => response.status)
          ),
      });
      for (const url of pages.slice(0, 80)) {
        const response = yield* Effect.promise(() => fetch(url));
        expect(response.status, url).toBeLessThan(400);
        const html = yield* Effect.promise(() => response.text());
        const { title, internalLinks } = readDocsHtml(html);
        expect(title, url).toBeTruthy();
        const targets = internalLinks.map((href) =>
          new URL(href, published.siteUrl).toString()
        );
        const statuses = yield* Effect.forEach(
          [...new Set(targets)],
          (target) =>
            Cache.get(linkStatus, target).pipe(
              Effect.map((value) => [target, value] as const)
            ),
          { concurrency: "unbounded" }
        );
        for (const [target, status] of statuses) {
          expect(status, `${target} linked from ${url}`).toBeLessThan(400);
        }
      }
    })
  ));
