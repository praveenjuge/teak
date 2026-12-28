import { expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { currentRequest } from "../requestContext";
import { RequestSession } from "../requestSession";
import { withRequest } from "../requestStorage";
import { ServerTimings } from "../serverTiming";

const context = {
  nonce: "nonce",
  session: new RequestSession(new Request("http://localhost:3142/app/")),
  timings: new ServerTimings(0),
};

it.live("what runs for a request finds it, and nothing after does", () =>
  Effect.gen(function* () {
    const read = Effect.andThen(Effect.sleep(1), Effect.sync(currentRequest));
    expect(yield* withRequest(context, read)).toBe(context);
    expect(currentRequest()).toBeUndefined();
  })
);

it.live("a failure stays the error it was", () =>
  Effect.gen(function* () {
    const failed = withRequest(context, Effect.fail("refused" as const));
    expect(yield* Effect.flip(failed)).toBe("refused");
    expect(currentRequest()).toBeUndefined();
  })
);
