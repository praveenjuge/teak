import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Data, Effect } from "effect";
import {
  HOST_FAILURES_TO_OPEN,
  hostCircuitState,
  hostKey,
  throughHostCircuit,
} from "./hostBreaker";

class Down extends Data.TaggedError("Down")<{ down: boolean }> {}
class Paused extends Data.TaggedError("Paused") {}

const call = (url: string, down: boolean | null) => {
  const request: Effect.Effect<string, Down> =
    down === null ? Effect.succeed("ran") : Effect.fail(new Down({ down }));
  return request.pipe(
    throughHostCircuit(
      url,
      (error) => error.down,
      () => new Paused()
    ),
    Effect.match({
      onFailure: (error) => error._tag,
      onSuccess: (answer) => answer,
    })
  );
};

describe("host circuits", () => {
  it("key on the host name", () => {
    expect(hostKey("https://Media.Example.org/a?b=c")).toBe(
      "media.example.org"
    );
    expect(hostKey("not a url")).toBe("not a url");
  });

  it.live("open after the host stops answering, for that host only", () =>
    Effect.gen(function* () {
      const url = "https://down.circuit.test/feed.xml";
      for (let i = 0; i < HOST_FAILURES_TO_OPEN; i++) {
        expect(yield* call(url, true)).toBe("Down");
      }
      expect((yield* hostCircuitState(url))._tag).toBe("Open");
      expect(yield* call(url, null)).toBe("Paused");
      expect(yield* call("https://up.circuit.test/feed.xml", null)).toBe("ran");
    })
  );

  it.live("don't count failures that are about the request", () =>
    Effect.gen(function* () {
      const url = "https://refused.circuit.test/post";
      for (let i = 0; i < HOST_FAILURES_TO_OPEN * 2; i++) {
        expect(yield* call(url, false)).toBe("Down");
      }
      expect(yield* call(url, null)).toBe("ran");
    })
  );

  it.live("a success resets the count", () =>
    Effect.gen(function* () {
      const url = "https://flaky.circuit.test/post";
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < HOST_FAILURES_TO_OPEN - 1; i++) {
          yield* call(url, true);
        }
        expect(yield* call(url, null)).toBe("ran");
      }
    })
  );
});
