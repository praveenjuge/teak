import { expect, mock, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

mock.module("@teak/shared/telemetry/clientTelemetry", () => ({
  captureClientException: mock(),
}));
const { deleteAccountAndLeave, LEAVE_AFTER_DELETION_URL } =
  await import("../accountDeletion");
const { workosEntryRedirect } = await import("../auth-entry");

it.live(
  "a sign-out that fails after the deletion leaves anyway, without reporting a failed deletion",
  () =>
    Effect.gen(function* () {
      const leave = mock();
      const onDeleted = mock();
      yield* Effect.promise(() =>
        expect(
          Effect.runPromise(
            deleteAccountAndLeave({
              deleteAccount: Effect.succeed(null),
              leave,
              onDeleted,
              signOut: Effect.fail(new Error("network")),
            })
          )
        ).resolves.toBeUndefined()
      );
      expect(onDeleted).toHaveBeenCalledTimes(1);
      expect(leave).toHaveBeenCalledTimes(1);
    })
);

it.live("a deletion that fails is reported, and nothing signs out", () =>
  Effect.gen(function* () {
    const signOut = mock();
    const onDeleted = mock();
    yield* Effect.promise(() =>
      expect(
        Effect.runPromise(
          deleteAccountAndLeave({
            deleteAccount: Effect.fail(new Error("Server Error")),
            leave: mock(),
            onDeleted,
            signOut: Effect.sync(signOut),
          })
        )
      ).rejects.toThrow("Server Error")
    );
    expect(onDeleted).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  })
);

test("leaving after a deletion isn't sent back into the app by a live session", () => {
  const url = new URL(LEAVE_AFTER_DELETION_URL, "http://localhost:3000");
  expect(workosEntryRedirect(url, true)).toBeNull();
  // Plain /sign-in would be.
  expect(
    workosEntryRedirect(new URL("/sign-in", "http://localhost:3000"), true)
  ).not.toBeNull();
});
