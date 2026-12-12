import { expect, test } from "bun:test";
import { fakeVaults, TEST_VAULT } from "../test/fakeVault";
import { createBackend } from "./backend";

test("a failed pipelined call can retry before its target resolves and still disposes it once", async () => {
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
  await expect(
    backend.exports().isCancelRequested({ jobId: "job" })
  ).rejects.toThrow("workflow_rpc_unavailable:isCancelRequested:unavailable");
  expect(releases).toBe(0);
  target.resolve({
    [Symbol.dispose]() {
      releases += 1;
      released.resolve();
    },
  });
  await released.promise;
  expect(releases).toBe(1);
});
