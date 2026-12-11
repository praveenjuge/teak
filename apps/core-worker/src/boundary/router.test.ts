import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { Env } from "../backend/env";
import { makeRouter, route } from "./router";

const serve = (
  router: ReturnType<typeof makeRouter>,
  request: Request
): Promise<Response | null> =>
  Effect.runPromise(
    router({
      ctx: { waitUntil: () => undefined },
      env: {} as Env,
      request,
    }) as Effect.Effect<Response | null>
  );

describe("makeRouter", () => {
  test("hands back the route's own Response, as a WebSocket upgrade needs", async () => {
    const own = new Response("socket", { status: 200 });
    const router = makeRouter([
      route("GET", "/app/live", () => Effect.succeed(own)),
    ]);
    const answered = await serve(
      router,
      new Request("http://localhost/app/live")
    );
    expect(answered).toBe(own);
  });

  test("answers null for a request no route takes", async () => {
    const router = makeRouter([
      route("GET", "/v1", () => Effect.succeed(new Response("ok"))),
    ]);
    expect(
      await serve(router, new Request("http://localhost/nowhere"))
    ).toBeNull();
    expect(
      await serve(
        router,
        new Request("http://localhost/v1", { method: "POST" })
      )
    ).toBeNull();
  });
});
