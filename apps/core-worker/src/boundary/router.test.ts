import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Env } from "../backend/env";
import { makeRouter, route } from "./router";

const serve = (
  router: ReturnType<typeof makeRouter>,
  request: Request
): Effect.Effect<Response | null, unknown> =>
  router({
    ctx: { waitUntil: () => undefined },
    env: {} as Env,
    request,
  }) as Effect.Effect<Response | null>;

describe("makeRouter", () => {
  it.live(
    "hands back the route's own Response, as a WebSocket upgrade needs",
    () =>
      Effect.gen(function* () {
        const own = new Response("socket", { status: 200 });
        const router = makeRouter([
          route("GET", "/app/live", () => Effect.succeed(own)),
        ]);
        const answered = yield* serve(
          router,
          new Request("http://localhost/app/live")
        );
        expect(answered).toBe(own);
      })
  );

  it.live("answers null for a request no route takes", () =>
    Effect.gen(function* () {
      const router = makeRouter([
        route("GET", "/v1", () => Effect.succeed(new Response("ok"))),
      ]);
      expect(
        yield* serve(router, new Request("http://localhost/nowhere"))
      ).toBeNull();
      expect(
        yield* serve(
          router,
          new Request("http://localhost/v1", { method: "POST" })
        )
      ).toBeNull();
    })
  );
});
