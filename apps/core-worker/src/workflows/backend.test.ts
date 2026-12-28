import { expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failureText } from "../test/effects";
import { fakeVaults, TEST_VAULT } from "../test/fakeVault";
import { createBackend } from "./backend";

it.live(
  "a failed pipelined call can retry before its target resolves and still disposes it once",
  () =>
    Effect.gen(function* () {
      const target = Promise.withResolvers<Disposable>();
      const released = Promise.withResolvers<void>();
      let releases = 0;
      const stub = fakeVaults({
        call: () => Promise.reject(new Error("unavailable")),
      }).getByName();
      const open = stub.exports;
      stub.exports = (owner) =>
        Object.assign(target.promise, {
          isCancelRequested: open(owner).isCancelRequested,
        }) as unknown as ReturnType<typeof open>;
      const backend = createBackend(
        { USER_VAULT: { getByName: () => stub } },
        { vault: TEST_VAULT }
      );
      expect(
        yield* failureText(
          Effect.promise(() =>
            backend.exports().isCancelRequested({ jobId: "job" })
          )
        )
      ).toContain("workflow_rpc_unavailable:isCancelRequested:unavailable");
      expect(releases).toBe(0);
      target.resolve({
        [Symbol.dispose]() {
          releases += 1;
          released.resolve();
        },
      });
      yield* Effect.promise(() => released.promise);
      expect(releases).toBe(1);
    })
);
