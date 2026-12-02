import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const realConvexReact = await import("convex/react");

const realQueryHooks = await import("@/lib/queryHooks");
mock.module("convex/react", () => ({
  ...realConvexReact,
  useAction: () => mock(),
  useMutation: () => mock(),
}));
const mockedConvexReact = await import("convex/react");
mock.module("@/lib/queryHooks", () => ({
  ...realQueryHooks,
  useMutation: (...args: unknown[]) =>
    (mockedConvexReact.useMutation as (...a: unknown[]) => unknown)(...args),
  useAction: (...args: unknown[]) =>
    (mockedConvexReact.useAction as (...a: unknown[]) => unknown)(...args),
  useReadAction: (...args: unknown[]) =>
    (mockedConvexReact.useAction as (...a: unknown[]) => unknown)(...args),
  useQuery: () => ({ canCreateCard: true }),
}));
mock.module("@/hooks", () => ({
  useGlobalFileDrop: () => ({
    enqueueFiles: mock(),
    isUploading: false,
    queueSize: 0,
  }),
}));
const uploadFile = mock(() => Promise.resolve({ success: true }));
mock.module("@/hooks/useFileUploadCore", () => ({
  useFileUploadCore: () => ({ uploadFile }),
}));
mock.module("@/components/ui/dialog", () => ({
  Dialog: ({
    children,
    onOpenChange,
    open,
  }: {
    children: ReactNode;
    onOpenChange: (
      open: boolean,
      details: { cancel: () => void; reason: string }
    ) => void;
    open: boolean;
  }) =>
    open ? (
      <div data-dialog="">
        <button
          onClick={() =>
            onOpenChange(false, {
              cancel: () => undefined,
              reason: "close-press",
            })
          }
          type="button"
        >
          Dismiss
        </button>
        {children}
      </div>
    ) : null,
  DialogContent: ({ children }: { children: ReactNode }) => children,
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AddCardProvider } = await import("../AddCardActions");
const { LibraryCommandsProvider, useRunLibraryCommand } = await import(
  "@/components/providers/LibraryCommandsProvider"
);
let runCommand: ReturnType<typeof useRunLibraryCommand> = () => false;
function CommandProbe() {
  runCommand = useRunLibraryCommand();
  return null;
}
const pressRecordAudio = () => runCommand("recordAudio");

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
        <LibraryCommandsProvider>
          <CommandProbe />
          <AddCardProvider>
            <span />
          </AddCardProvider>
        </LibraryCommandsProvider>
      </TestRouter>
    )
  );
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent === name
  ) as HTMLButtonElement;

test("closing the dialog while the microphone prompt is open never starts a recording", async () => {
  await act(() => {
    pressRecordAudio();
  });
  await act(async () => button("Dismiss").click());
  await act(async () => grantMicrophone?.());

  expect(recorderStarts).not.toHaveBeenCalled();
  expect(stopTrack).toHaveBeenCalledTimes(1);
  // Nothing is left running, so a new recording can start.
  expect(pressRecordAudio()).toBe(true);
  expect(document.querySelector("[data-dialog]")).toBeNull();
});

test("granting the microphone with the dialog open starts recording", async () => {
  await act(() => {
    pressRecordAudio();
  });
  await act(async () => grantMicrophone?.());

  expect(recorderStarts).toHaveBeenCalledTimes(1);
  expect(stopTrack).not.toHaveBeenCalled();
});

test("a closed start that fails later leaves the next recording running", async () => {
  await act(() => {
    pressRecordAudio();
  });
  const denyFirst = denyMicrophone;
  await act(async () => button("Dismiss").click());
  await act(() => {
    pressRecordAudio();
  });
  await act(async () => grantMicrophone?.());
  await act(async () => denyFirst?.());

  expect(recorderStarts).toHaveBeenCalledTimes(1);
  expect(stopTrack).not.toHaveBeenCalled();
  expect(document.querySelector("[data-dialog]")).not.toBeNull();
});

test("dismissing the dialog while recording discards the recording", async () => {
  await act(() => {
    pressRecordAudio();
  });
  await act(async () => grantMicrophone?.());
  await act(async () => button("Dismiss").click());

  expect(uploadFile).not.toHaveBeenCalled();
  expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[data-dialog]")).toBeNull();
});

test("Discard throws the recording away and Stop and Save keeps it", async () => {
  await act(() => {
    pressRecordAudio();
  });
  await act(async () => grantMicrophone?.());
  await act(async () => button("Discard").click());
  expect(uploadFile).not.toHaveBeenCalled();

  await act(() => {
    pressRecordAudio();
  });
  await act(async () => grantMicrophone?.());
  await act(async () => button("Stop and Save").click());
  expect(uploadFile).toHaveBeenCalledTimes(1);
});

test("the R shortcut starts a recording, and waits while one is running", async () => {
  await act(() => {
    expect(pressRecordAudio()).toBe(true);
  });
  await act(async () => grantMicrophone?.());
  expect(recorderStarts).toHaveBeenCalledTimes(1);

  await act(() => {
    expect(pressRecordAudio()).toBe(false);
  });
  expect(recorderStarts).toHaveBeenCalledTimes(1);
});

test("a recording that fails to save stays in the dialog, to save again or download", async () => {
  uploadFile.mockImplementationOnce(() =>
    Promise.resolve({ error: "Upload failed", success: false })
  );
  await act(() => {
    pressRecordAudio();
  });
  await act(async () => grantMicrophone?.());
  await act(async () => button("Stop and Save").click());

  const dialog = () => document.querySelector("[data-dialog]");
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

  await act(async () => button("Try again").click());
  expect(uploadFile).toHaveBeenCalledTimes(2);
  expect(dialog()).toBeNull();
});

test("while a recording saves it can be downloaded, and closing the dialog doesn't lose it", async () => {
  let finishSave: (result: unknown) => void = () => undefined;
  uploadFile.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishSave = resolve;
      })
  );
  await act(() => {
    pressRecordAudio();
  });
  await act(async () => grantMicrophone?.());
  await act(async () => button("Stop and Save").click());

  const dialog = () => document.querySelector("[data-dialog]");
  expect(dialog()?.querySelector("p")?.textContent).toBe("Saving recording…");
  expect(button("Download").disabled).toBe(false);
  expect(button("Try again").disabled).toBe(true);

  // Close it while the save waits, as offline it can wait a long time.
  await act(async () => button("Dismiss").click());
  expect(dialog()).toBeNull();

  // Record audio (or R) brings it back rather than starting another.
  await act(() => {
    pressRecordAudio();
  });
  expect(dialog()?.querySelector("p")?.textContent).toBe("Saving recording…");
  expect(recorderStarts).toHaveBeenCalledTimes(1);
  await act(async () => button("Dismiss").click());
  await act(() => {
    expect(pressRecordAudio()).toBe(true);
  });
  expect(dialog()).not.toBeNull();
  expect(recorderStarts).toHaveBeenCalledTimes(1);
  await act(async () => button("Dismiss").click());

  await act(async () => finishSave({ error: "Upload failed", success: false }));
  expect(dialog()?.querySelector("p")?.textContent).toBe(
    "Couldn't save the recording. Try again, or download it to keep it."
  );
  expect(button("Try again").disabled).toBe(false);
});
