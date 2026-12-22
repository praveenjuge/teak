import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
mock.module("@teak/shared/clientTelemetry", () => ({
  captureClientException: mock(),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { useSignOut } = await import("../useSignOut");

let api: ReturnType<typeof useSignOut> | undefined;
function Harness() {
  api = useSignOut();
  return null;
}
let root: Root | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
});

test("a failed sign-out says so, and a second press while one runs does nothing", async () => {
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <transport.Provider>
        <Harness />
      </transport.Provider>
    )
  );

  await act(() => {
    api?.signOut();
    api?.signOut();
  });
  expect(started).toHaveBeenCalledTimes(1);
  expect(api?.signingOut).toBe(true);

  await act(async () => {
    fail(new Error("network"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(toastError).toHaveBeenCalledWith(
    "Failed to sign out. Please try again."
  );
  expect(api?.signingOut).toBe(false);

  await act(async () => {
    api?.signOut();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(started).toHaveBeenCalledTimes(2);
  expect(api?.signingOut).toBe(false);
});
