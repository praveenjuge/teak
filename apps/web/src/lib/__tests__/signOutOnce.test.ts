import { expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
let release: () => void = () => undefined;
let fail: (error: Error) => void = () => undefined;
const started = mock();
const signOut = Effect.callback<void, Error>((resume) => {
  started();
  release = () => resume(Effect.void);
  fail = (error) => resume(Effect.fail(error));
});
mock.module("@/lib/sign-out-client", () => ({ signOut }));
const toastError = mock();
mock.module("@/components/ui/toast", () => ({ toast: { error: toastError } }));
mock.module("@teak/shared/telemetry/clientTelemetry", () => ({
  captureClientException: mock(),
}));

const { AtomRegistry } = await import("effect/reactivity");
const { signingOutAtom, signOutOnce } = await import("../signOutOnce");

const registry = AtomRegistry.make();
const press = () =>
  Effect.runFork(
    Effect.provideService(signOutOnce, AtomRegistry.AtomRegistry, registry)
  );
const signingOut = () => registry.get(signingOutAtom);
const settle = () => Effect.sleep(1);

it.live(
  "a failed sign-out says so, and a second press while one runs does nothing",
  () =>
    Effect.gen(function* () {
      press();
      press();
      expect(started).toHaveBeenCalledTimes(1);
      expect(signingOut()).toBe(true);

      fail(new Error("network"));
      yield* settle();
      expect(toastError).toHaveBeenCalledWith(
        "Failed to sign out. Please try again."
      );
      expect(signingOut()).toBe(false);

      press();
      release();
      yield* settle();
      expect(started).toHaveBeenCalledTimes(2);
      expect(signingOut()).toBe(false);
    })
);
