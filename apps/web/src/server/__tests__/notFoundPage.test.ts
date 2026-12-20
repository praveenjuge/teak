import { expect, test } from "bun:test";
import { Effect } from "effect";
import { notFoundPage } from "../notFoundPage";

test("a missing page offers a localized way home before any app scripts run", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* notFoundPage("es", "page-nonce", "/app/site.css");
      expect(response.status).toBe(404);
      expect(response.headers.get("Content-Type")).toContain("text/html");
      const html = yield* Effect.promise(() => response.text());
      expect(html).toContain('lang="es"');
      expect(html).toContain("Página no encontrada · Teak");
      expect(html).toMatch(
        /<a [^>]*href="\/app\/"[^>]*>Ir a sus tarjetas<\/a>/u
      );
      expect(html).toContain('nonce="page-nonce"');
      expect(html).toContain('href="/app/site.css"');
      expect(html).not.toContain('<script type="module"');
    })
  ));
