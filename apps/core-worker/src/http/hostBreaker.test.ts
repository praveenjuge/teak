import { describe, expect, test } from "bun:test";
import { Data, Effect, Result } from "effect";
import {
  HOST_FAILURES_TO_OPEN,
  hostCircuitState,
  hostKey,
  throughHostCircuit,
} from "./hostBreaker";

class Down extends Data.TaggedError("Down")<{ down: boolean }> {}
class Paused extends Data.TaggedError("Paused") {}

/** One call through `url`'s circuit; "ran" when it reached the host. */
const call = (url: string, down: boolean | null) =>
  Effect.runPromise(
    Effect.result(
      (down === null
        ? Effect.succeed("ran")
        : Effect.fail(new Down({ down }))
      ).pipe(
        throughHostCircuit(
          url,
          (error) => error.down,
          () => new Paused()
        )
      )
    )
  ).then((result) =>
    Result.isSuccess(result) ? result.success : result.failure._tag
  );

describe("host circuits", () => {
  test("key on the host name", () => {
    expect(hostKey("https://Media.Example.org/a?b=c")).toBe(
      "media.example.org"
    );
    expect(hostKey("not a url")).toBe("not a url");
  });

  test("open after the host stops answering, for that host only", async () => {
    const url = "https://down.circuit.test/feed.xml";
    for (let i = 0; i < HOST_FAILURES_TO_OPEN; i++) {
      expect(await call(url, true)).toBe("Down");
    }
    expect((await Effect.runPromise(hostCircuitState(url)))._tag).toBe("Open");
    expect(await call(url, null)).toBe("Paused");
    expect(await call("https://up.circuit.test/feed.xml", null)).toBe("ran");
  });

  test("don't count failures that are about the request", async () => {
    const url = "https://refused.circuit.test/post";
    for (let i = 0; i < HOST_FAILURES_TO_OPEN * 2; i++) {
      expect(await call(url, false)).toBe("Down");
    }
    expect(await call(url, null)).toBe("ran");
  });

  test("a success resets the count", async () => {
    const url = "https://flaky.circuit.test/post";
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < HOST_FAILURES_TO_OPEN - 1; i++) {
        await call(url, true);
      }
      expect(await call(url, null)).toBe("ran");
    }
  });
});
