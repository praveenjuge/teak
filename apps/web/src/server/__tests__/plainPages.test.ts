import { expect, test } from "bun:test";
import { Effect } from "effect";
import { failedPage, notFoundPage } from "../plainPages";

test("a missing page offers a localized way home before any app scripts run", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* notFoundPage({
        locale: "es",
        nonce: "page-nonce",
      });
      expect(response.status).toBe(404);
      expect(response.headers.get("Content-Type")).toContain("text/html");
      const html = yield* Effect.promise(() => response.text());
      expect(html).toContain('lang="es"');
      expect(html).toContain("Página no encontrada · Teak");
      expect(html).toMatch(
        /<a [^>]*href="\/app\/"[^>]*>Ir a sus tarjetas<\/a>/u
      );
      expect(html).toContain('nonce="page-nonce"');
      expect(html).toContain('rel="stylesheet"');
      expect(html).not.toContain('<script type="module"');
    })
  ));

test("a page that couldn't be drawn offers its own address again", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* failedPage(
        { locale: "en", nonce: "page-nonce" },
        "/app/?tag=a&sort=oldest"
      );
      expect(response.status).toBe(500);
      const html = yield* Effect.promise(() => response.text());
      expect(html).toMatch(/<title[^>]*>Teak<\/title>/u);
      expect(html).toContain("Something went wrong. Please try again.");
      expect(html).toMatch(
        /<a [^>]*href="\/app\/\?tag=a&amp;sort=oldest"[^>]*>Try again<\/a>/u
      );
    })
  ));
