import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The real hooks, over a fake app API whose reads never answer.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

mock.module("../useDeviceSessions", () => ({
  useDeviceSessions: () => ({ isCurrentIdentity: () => false }),
}));
mock.module("@teak/shared/clientTelemetry", () => ({
  captureClientException: mock(),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useSettingsController } = await import("../useSettingsController");

let controller: ReturnType<typeof useSettingsController> | undefined;
function Harness() {
  controller = useSettingsController({
    onDeleteAccount: Effect.fail(new Error("offline")),
    onOpenExternal: () => undefined,
    onSignOut: Effect.void,
  });
  return null;
}
let root: Root | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
});

test("reopening Delete account starts without the last attempt's error", async () => {
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <transport.Provider>
        <Harness />
      </transport.Provider>
    )
  );
  await act(() => controller?.setDeleteDialogOpen(true));
  await act(async () => {
    await Effect.runPromise(controller?.handleDeleteAccount() ?? Effect.void);
  });
  expect(controller?.deleteDialogError).toBe(
    "Something went wrong while deleting your account."
  );

  await act(() => controller?.setDeleteDialogOpen(false));
  await act(() => controller?.setDeleteDialogOpen(true));
  expect(controller?.deleteDialogError).toBeNull();
});
