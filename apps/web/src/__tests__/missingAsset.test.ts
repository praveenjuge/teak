import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Layer, Option } from "effect";
import { appAssetResponse } from "../server/missingAsset";
import { WorkerPlatform } from "../server/runtime";

const IMMUTABLE = "public, max-age=31536000, immutable";

// Static assets as Cloudflare answers them: public/_headers' rule for
// /app/assets lands on the 404 page as well as on a file.
const ASSETS = {
  fetch: (request: Request) =>
    Promise.resolve(
      new URL(request.url).pathname === "/app/assets/index-new1.js"
        ? new Response("code", { headers: { "Cache-Control": IMMUTABLE } })
        : new Response("<h1>Page not found</h1>", {
            status: 404,
            headers: {
              "Cache-Control": IMMUTABLE,
              "Content-Type": "text/html",
            },
          })
    ),
};

const answer = (pathname: string, env: object = { ASSETS }) =>
  appAssetResponse(new Request(`https://teak.test${pathname}`)).pipe(
    Effect.provide(
      Layer.succeed(
        WorkerPlatform,
        WorkerPlatform.of({ env, waitUntil: () => undefined })
      )
    ),
    Effect.map(Option.getOrNull)
  );

describe("the app's built files", () => {
  it.live(
    "a file this deploy has is served as the static assets answer it",
    () =>
      Effect.gen(function* () {
        const response = yield* answer("/app/assets/index-new1.js");
        expect(response?.status).toBe(200);
        expect(response?.headers.get("cache-control")).toBe(IMMUTABLE);
        expect(yield* Effect.promise(async () => response?.text())).toBe(
          "code"
        );
      })
  );

  it.live("a missing file is a plain 404 that's never cached", () =>
    Effect.gen(function* () {
      for (const env of [{ ASSETS }, {}]) {
        const response = yield* answer(
          "/app/assets/LibraryScreen-old123.js",
          env
        );
        expect(response?.status).toBe(404);
        expect(response?.headers.get("cache-control")).toBe("no-store");
        expect(response?.headers.get("content-type")).toContain("text/plain");
        expect(yield* Effect.promise(async () => response?.text())).toBe(
          "Not found"
        );
      }
    })
  );

  it.live("leaves every other path to the app", () =>
    Effect.gen(function* () {
      for (const path of [
        "/",
        "/app/assets",
        "/assets/x.js",
        "/app/settings/assets/x.js",
        "/app/ingest/e",
      ]) {
        expect(yield* answer(path)).toBeNull();
      }
    })
  );
});
