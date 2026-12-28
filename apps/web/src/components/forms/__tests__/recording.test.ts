import { afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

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
  saveIdOf: () => "save_recording",
}));
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { addCardServices } = await import("../addCardServices");
const { ShellOverlays } = await import("@/components/app-shell/ShellOverlays");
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

let root: Page | undefined;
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

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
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
      root = openPage(container, transport.client);
      yield* act(() => {
        root?.run(addCardServices);
        root?.show(draw(ShellOverlays, {}));
      });
      yield* act(transport.settle);
    })
  )
);

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);

const start = () =>
  act(() =>
    Effect.gen(function* () {
      expect(pressRecordAudio()).toBe(true);
      yield* transport.settle();
    })
  );

const dialog = () =>
  document.querySelector('[role="dialog"]:not([data-ending-style])');
const dismiss = () =>
  act(() =>
    Effect.gen(function* () {
      const popup = dialog();
      expect(popup).not.toBeNull();
      popup?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
      yield* transport.settle();
    })
  );

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent === name
  ) as HTMLButtonElement;

it.live(
  "closing the dialog while the microphone prompt is open never starts a recording",
  () =>
    Effect.gen(function* () {
      yield* start();
      yield* dismiss();
      yield* act(() =>
        Effect.gen(function* () {
          grantMicrophone?.();
          yield* Effect.sleep(1);
        })
      );

      expect(recorderStarts).not.toHaveBeenCalled();
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(dialog()).toBeNull();
    })
);

it.live(
  "a closed start that fails later leaves the next recording running",
  () =>
    Effect.gen(function* () {
      yield* start();
      const denyFirst = denyMicrophone;
      yield* dismiss();
      yield* start();
      yield* act(() =>
        Effect.gen(function* () {
          grantMicrophone?.();
          yield* Effect.sleep(1);
        })
      );
      yield* act(() => Effect.sync(() => denyFirst?.()));

      expect(recorderStarts).toHaveBeenCalledTimes(1);
      expect(stopTrack).not.toHaveBeenCalled();
      expect(dialog()).not.toBeNull();
    })
);

it.live("dismissing the dialog while recording discards the recording", () =>
  Effect.gen(function* () {
    yield* start();
    yield* act(() =>
      Effect.gen(function* () {
        grantMicrophone?.();
        yield* Effect.sleep(1);
      })
    );
    yield* dismiss();

    expect(uploadFile).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  })
);

it.live("the dialog keeps its last words while it closes", () =>
  Effect.gen(function* () {
    yield* start();
    yield* act(() =>
      Effect.gen(function* () {
        grantMicrophone?.();
        yield* Effect.sleep(1);
      })
    );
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
    yield* dismiss();
    observer.disconnect();

    expect(recording).toBeTruthy();
    expect(seen).toEqual([]);
  })
);

it.live(
  "a recording that fails to save stays in the dialog, to save again or download",
  () =>
    Effect.gen(function* () {
      uploadFile.mockImplementationOnce(() =>
        Effect.succeed({ error: "Upload failed", success: false })
      );
      yield* start();
      yield* act(() =>
        Effect.gen(function* () {
          grantMicrophone?.();
          yield* Effect.sleep(1);
        })
      );
      yield* act(() =>
        Effect.gen(function* () {
          button("Stop and Save").click();
          yield* Effect.sleep(1);
        })
      );

      expect(dialog()).not.toBeNull();
      expect(dialog()?.querySelector("p")?.textContent).toBe(
        "Couldn't save the recording. Try again, or download it to keep it."
      );

      const createObjectURL = mock(() => "blob:recording");
      const downloads: string[] = [];
      Object.assign(URL, { createObjectURL, revokeObjectURL: mock() });
      const realClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function click(
        this: HTMLAnchorElement
      ) {
        downloads.push(this.download);
      };
      yield* Effect.gen(function* () {
        yield* act(() => Effect.sync(() => button("Download").click()));
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            HTMLAnchorElement.prototype.click = realClick;
          })
        )
      );
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(downloads[0]).toMatch(/^recording_\d+\.webm$/);

      yield* act(() =>
        Effect.gen(function* () {
          button("Try again").click();
          yield* transport.settle();
        })
      );
      expect(uploadFile).toHaveBeenCalledTimes(2);
      expect(dialog()).toBeNull();
    })
);

it.live(
  "while a recording saves it can be downloaded, and closing the dialog doesn't lose it",
  () =>
    Effect.gen(function* () {
      let finishSave: (result: unknown) => void = () => undefined;
      uploadFile.mockImplementationOnce(() =>
        Effect.callback<unknown>((resume) => {
          finishSave = (result) => resume(Effect.succeed(result));
        })
      );
      yield* start();
      yield* act(() =>
        Effect.gen(function* () {
          grantMicrophone?.();
          yield* Effect.sleep(1);
        })
      );
      yield* act(() =>
        Effect.gen(function* () {
          button("Stop and Save").click();
          yield* Effect.sleep(1);
        })
      );

      expect(dialog()?.querySelector("p")?.textContent).toBe(
        "Saving recording…"
      );
      expect(button("Download").disabled).toBe(false);
      expect(button("Try again").disabled).toBe(true);

      yield* dismiss();
      expect(dialog()).toBeNull();

      yield* start();
      expect(dialog()?.querySelector("p")?.textContent).toBe(
        "Saving recording…"
      );
      expect(recorderStarts).toHaveBeenCalledTimes(1);
      yield* dismiss();
      yield* act(() => {
        expect(pressRecordAudio()).toBe(true);
      });
      expect(dialog()).not.toBeNull();
      expect(recorderStarts).toHaveBeenCalledTimes(1);
      yield* dismiss();

      yield* act(() =>
        Effect.sync(() =>
          finishSave({ error: "Upload failed", success: false })
        )
      );
      expect(dialog()?.querySelector("p")?.textContent).toBe(
        "Couldn't save the recording. Try again, or download it to keep it."
      );
      expect(button("Try again").disabled).toBe(false);
    })
);

it.live("a grant after leaving the library releases the microphone", () =>
  Effect.gen(function* () {
    yield* start();
    yield* act(() => root?.close());
    root = undefined;
    yield* act(() =>
      Effect.gen(function* () {
        grantMicrophone?.();
        yield* transport.settle();
      })
    );
    expect(recorderStarts).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  })
);

const outsidePress = () =>
  act(() =>
    Effect.gen(function* () {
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
      yield* transport.settle();
    })
  );

it.live(
  "outside presses dismiss a pending prompt but protect an active recording",
  () =>
    Effect.gen(function* () {
      yield* start();
      yield* outsidePress();
      expect(dialog()).toBeNull();
      yield* start();
      yield* act(() =>
        Effect.gen(function* () {
          grantMicrophone?.();
          yield* transport.settle();
        })
      );
      yield* outsidePress();
      expect(dialog()).not.toBeNull();
      expect(stopTrack).not.toHaveBeenCalled();
      yield* dismiss();
      expect(stopTrack).toHaveBeenCalledTimes(1);
    })
);
