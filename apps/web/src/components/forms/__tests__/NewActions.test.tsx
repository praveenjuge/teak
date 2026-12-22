import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { NewActions } = await import("../NewActions");

test("New dispatches upload and recording in the input event, then opens the composer after dismissal", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const controls = {
    newNote: mock(() => undefined),
    recordAudio: mock(() => undefined),
    uploadFiles: mock(() => undefined),
  };
  const settle = () => act(() => window.happyDOM.waitUntilComplete());
  const press = (key: string) => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
  };
  const reopen = async () => {
    await settle();
    expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "false"
    );
    await act(() => host.querySelector("button")?.click());
    await settle();
  };
  try {
    await act(() =>
      root.render(
        <EffectView
          component={NewActions}
          onEmit={(event) => {
            if (event._tag === "Picked") {
              controls[event.value]();
            }
          }}
          props={{
            add: { canStartRecording: true, isUploading: false, newNote: true },
            className: "",
            phone: true,
          }}
        />
      )
    );
    await settle();
    await act(() => {
      press("u");
      expect(controls.uploadFiles).toHaveBeenCalledTimes(1);
    });
    await reopen();
    await act(() => {
      host.querySelector<HTMLElement>('[aria-keyshortcuts="R"]')?.click();
      expect(controls.recordAudio).toHaveBeenCalledTimes(1);
    });
    await reopen();
    await act(() => press("n"));
    await settle();
    expect(controls.newNote).toHaveBeenCalledTimes(1);
    expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "false"
    );
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});
