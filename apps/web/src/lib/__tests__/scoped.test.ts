import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import {
  after,
  attempt,
  listen,
  Rejected,
  runInScope,
  whenIdle,
} from "../scoped";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

describe("scoped Effects", () => {
  test("a listener stays until its Scope closes", () => {
    const target = new EventTarget();
    let heard = 0;
    const close = runInScope(listen(target, "ping", () => heard++));
    target.dispatchEvent(new Event("ping"));
    close();
    target.dispatchEvent(new Event("ping"));
    expect(heard).toBe(1);
  });

  test("a timer that hasn't fired is dropped with its Scope", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let fired = false;
        const close = runInScope(
          after(5, () => {
            fired = true;
          })
        );
        close();
        yield* Effect.sleep(20);
        expect(fired).toBe(false);
      })
    ));

  test("whenIdle ignores a failing preload", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const close = runInScope(whenIdle(Effect.fail("offline")));
        yield* Effect.sleep(250);
        close();
      })
    ));

  test("attempt keeps what the promise rejected with", () => {
    const cause = new Error("refused");
    const failing = {
      // biome-ignore lint/suspicious/noThenProperty: a thenable that rejects.
      then: (_ok: unknown, fail: (error: unknown) => void) => fail(cause),
    } as PromiseLike<never>;
    return Effect.runPromise(
      Effect.flip(attempt(() => failing)).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result).toBeInstanceOf(Rejected);
            expect(result.cause).toBe(cause);
          })
        )
      )
    );
  });
});
