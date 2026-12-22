import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.seed("getMe", {
  data: { id: "user_a", email: "a@example.com", canCreateCard: true },
});
const uploadFile = mock(
  (): Effect.Effect<unknown> => Effect.succeed({ success: true })
);
mock.module("@/lib/upload/fileUploads", () => ({
  fileUploads: Effect.succeed({ uploadFile }),
}));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { addCardServices } = await import("../addCardServices");
const { ShellOverlays } = await import("@/components/app-shell/ShellOverlays");
const { EffectView } = await import("@/components/ui/EffectView");
const { Running } = await import("@/__tests__/helpers/Running");
await import("../RecordingDialog");
const { runLibraryCommand } = await import("@/lib/libraryCommands");
const pressRecordAudio = () =>
  Effect.runSync(
    Effect.provideService(
      runLibraryCommand("recordAudio"),
      AtomRegistry.AtomRegistry,
      transport.client.registry
    )
  );

let root: Root | undefined;
let grantMicrophone: (() => void) | undefined;
let denyMicrophone: (() => void) | undefined;
const stopTrack = mock();
const recorderStarts = mock();

class FakeMediaRecorder {
  static isTypeSupported = () => true;
  mimeType = "audio/webm";
  ondataavailable: unknown = null;
  onstop: unknown = null;
  start = recorderStarts;
  state = "recording";
  stop() {
    this.state = "inactive";
    (this.onstop as (() => void) | null)?.();
  }
}

beforeEach(async () => {
  stopTrack.mockClear();
  recorderStarts.mockClear();
  uploadFile.mockClear();
  Object.assign(globalThis, { MediaRecorder: FakeMediaRecorder });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () =>
        new Promise((resolve, reject) => {
          grantMicrophone = () =>
            resolve({ getTracks: () => [{ stop: stopTrack }] });
          denyMicrophone = () =>
            reject(new DOMException("Denied", "NotAllowedError"));
        }),
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <Running effect={addCardServices}>
            <EffectView component={ShellOverlays} props={{}} />
          </Running>
        </transport.Provider>
      </TestRouter>
    )
  );
  await act(transport.settle);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const start = () =>
  act(async () => {
    expect(pressRecordAudio()).toBe(true);
    await transport.settle();
  });

const dialog = () =>
  document.querySelector('[role="dialog"]:not([data-ending-style])');
const dismiss = () =>
  act(async () => {
    const popup = dialog();
    expect(popup).not.toBeNull();
    popup?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
    await transport.settle();
  });

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent === name
  ) as HTMLButtonElement;

test("closing the dialog while the microphone prompt is open never starts a recording", async () => {
  await start();
  await dismiss();
  await act(async () => {
    grantMicrophone?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(recorderStarts).not.toHaveBeenCalled();
  expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
});

test("a closed start that fails later leaves the next recording running", async () => {
  await start();
  const denyFirst = denyMicrophone;
  await dismiss();
  await start();
  await act(async () => {
    grantMicrophone?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => denyFirst?.());

  expect(recorderStarts).toHaveBeenCalledTimes(1);
  expect(stopTrack).not.toHaveBeenCalled();
  expect(dialog()).not.toBeNull();
});

test("dismissing the dialog while recording discards the recording", async () => {
  await start();
  await act(async () => {
    grantMicrophone?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await dismiss();

  expect(uploadFile).not.toHaveBeenCalled();
  expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
});

test("the dialog keeps its last words while it closes", async () => {
  await start();
  await act(async () => {
    grantMicrophone?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const description = document.querySelector('[role="dialog"] p');
  const recording = description?.textContent;
  const seen: (string | null)[] = [];
  const observer = new MutationObserver(() =>
    seen.push(description?.textContent ?? null)
  );
  if (description) {
    observer.observe(description, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  }
  await dismiss();
  observer.disconnect();

  expect(recording).toBeTruthy();
  expect(seen).toEqual([]);
});

test("a recording that fails to save stays in the dialog, to save again or download", async () => {
  uploadFile.mockImplementationOnce(() =>
    Effect.succeed({ error: "Upload failed", success: false })
  );
  await start();
  await act(async () => {
    grantMicrophone?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    button("Stop and Save").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(dialog()).not.toBeNull();
  expect(dialog()?.querySelector("p")?.textContent).toBe(
    "Couldn't save the recording. Try again, or download it to keep it."
  );

  const createObjectURL = mock(() => "blob:recording");
  const downloads: string[] = [];
  Object.assign(URL, { createObjectURL, revokeObjectURL: mock() });
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
    downloads.push(this.download);
  };
  try {
    await act(async () => button("Download").click());
  } finally {
    HTMLAnchorElement.prototype.click = realClick;
  }
  expect(createObjectURL).toHaveBeenCalledTimes(1);
  expect(downloads[0]).toMatch(/^recording_\d+\.webm$/);

  await act(async () => {
    button("Try again").click();
    await transport.settle();
  });
  expect(uploadFile).toHaveBeenCalledTimes(2);
  expect(dialog()).toBeNull();
});

test("while a recording saves it can be downloaded, and closing the dialog doesn't lose it", async () => {
  let finishSave: (result: unknown) => void = () => undefined;
  uploadFile.mockImplementationOnce(() =>
    Effect.callback<unknown>((resume) => {
      finishSave = (result) => resume(Effect.succeed(result));
    })
  );
  await start();
  await act(async () => {
    grantMicrophone?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    button("Stop and Save").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(dialog()?.querySelector("p")?.textContent).toBe("Saving recording…");
  expect(button("Download").disabled).toBe(false);
  expect(button("Try again").disabled).toBe(true);

  await dismiss();
  expect(dialog()).toBeNull();

  await start();
  expect(dialog()?.querySelector("p")?.textContent).toBe("Saving recording…");
  expect(recorderStarts).toHaveBeenCalledTimes(1);
  await dismiss();
  await act(() => {
    expect(pressRecordAudio()).toBe(true);
  });
  expect(dialog()).not.toBeNull();
  expect(recorderStarts).toHaveBeenCalledTimes(1);
  await dismiss();

  await act(async () => finishSave({ error: "Upload failed", success: false }));
  expect(dialog()?.querySelector("p")?.textContent).toBe(
    "Couldn't save the recording. Try again, or download it to keep it."
  );
  expect(button("Try again").disabled).toBe(false);
});

test("a grant after leaving the library releases the microphone", async () => {
  await start();
  await act(() => root?.unmount());
  root = undefined;
  await act(async () => {
    grantMicrophone?.();
    await transport.settle();
  });
  expect(recorderStarts).not.toHaveBeenCalled();
  expect(stopTrack).toHaveBeenCalledTimes(1);
});

const outsidePress = () =>
  act(async () => {
    const viewport = dialog()?.parentElement;
    expect(viewport).toBeTruthy();
    viewport?.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerType: "touch",
        button: 0,
        isPrimary: true,
        bubbles: true,
        cancelable: true,
        pointerId: 1,
      })
    );
    viewport?.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerType: "touch",
        button: 0,
        isPrimary: true,
        bubbles: true,
        cancelable: true,
        pointerId: 1,
      })
    );
    await transport.settle();
  });

test("outside presses dismiss a pending prompt but protect an active recording", async () => {
  await start();
  await outsidePress();
  expect(dialog()).toBeNull();
  await start();
  await act(async () => {
    grantMicrophone?.();
    await transport.settle();
  });
  await outsidePress();
  expect(dialog()).not.toBeNull();
  expect(stopTrack).not.toHaveBeenCalled();
  await dismiss();
  expect(stopTrack).toHaveBeenCalledTimes(1);
});
