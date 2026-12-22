import { expect, test } from "bun:test";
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

test("what runs for a request finds it, and nothing after does", async () => {
  const read = Effect.andThen(Effect.sleep(1), Effect.sync(currentRequest));
  expect(await Effect.runPromise(withRequest(context, read))).toBe(context);
  expect(currentRequest()).toBeUndefined();
});

test("a failure stays the error it was", async () => {
  const failed = withRequest(context, Effect.fail("refused" as const));
  expect(await Effect.runPromise(Effect.flip(failed))).toBe("refused");
  expect(currentRequest()).toBeUndefined();
});
