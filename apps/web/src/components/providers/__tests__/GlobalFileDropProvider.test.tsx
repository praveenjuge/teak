import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const realSonner = await import("@/components/ui/toast");

let finalizeResult: Record<string, unknown>;
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { refused } = await import("@/__tests__/helpers/v1Refusal");
const transport = await createAppTransport();
transport.onCall((call) => {
  if (call.path === "createUpload") {
    return Promise.resolve({
      fileKey: "upload-key",
      uploadUrl: "https://uploads.test/file",
    });
  }
  if (finalizeResult.success) {
    return Promise.resolve({
      cardId: finalizeResult.cardId,
      status: "created",
    });
  }
  return Promise.reject(
    refused({
      code: finalizeResult.errorCode as string,
      message: finalizeResult.error as string,
    })
  );
});

const toastError = mock();
const toastSuccess = mock();
const toastWarning = mock();
mock.module("@/components/ui/toast", () => ({
  ...realSonner,
  toast: Object.assign(mock(), {
    ...realSonner.toast,
    dismiss: mock(),
    error: toastError,
    loading: mock(),
    success: toastSuccess,
    warning: toastWarning,
  }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TestRouter, testRouter } = await import("@/__tests__/helpers/router");
const { MAX_FILES_PER_UPLOAD } = await import("@teak/shared");
// The upload's own code loads on first use; load it now so a slow first
// import doesn't outlast the fake-timer loop below.
await import("@/lib/upload/uploadFile");
const { GlobalFileDropProvider } = await import("../GlobalFileDropProvider");
const { claimPaste } = await import("../fileDropZone");
const { enqueueFiles } = await import("@/lib/upload/uploads");
const { useAppStore } = await import("@/lib/appStore");
const { routerAtom } = await import("@/lib/routerAtom");
const { useAppFire } = await import("@/lib/appStore/useAppEffects");

const realFetch = globalThis.fetch;
let root: Root | undefined;
let router: ReturnType<typeof testRouter>;
let fire: ReturnType<typeof useAppFire>;

function Harness() {
  fire = useAppFire();
  useAppStore().registry.set(routerAtom, router);
  return null;
}

const files = (count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      new File(["note"], `note-${index}.txt`, { type: "text/plain" })
  );

const resultToasts = () => [
  ...toastSuccess.mock.calls,
  ...toastWarning.mock.calls,
  ...toastError.mock.calls,
];

async function enqueueAndWaitForResult(count: number) {
  await act(async () => fire(enqueueFiles(files(count))));
  for (let step = 0; step < 100 && resultToasts().length === 0; step += 1) {
    await act(async () => jest.advanceTimersByTime(100));
  }
}

beforeEach(async () => {
  finalizeResult = { success: true, cardId: "card-1" };
  for (const toastMock of [toastError, toastSuccess, toastWarning]) {
    toastMock.mockClear();
  }
  jest.useFakeTimers();
  globalThis.fetch = mock(
    async () => new Response(null, { status: 200 })
  ) as unknown as typeof fetch;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  router = testRouter();
  await act(() =>
    root?.render(
      <TestRouter router={router}>
        <transport.Provider>
          <GlobalFileDropProvider>
            <Harness />
          </GlobalFileDropProvider>
        </transport.Provider>
      </TestRouter>
    )
  );
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  globalThis.fetch = realFetch;
  jest.useRealTimers();
});

test("picking too many files ends in one closing toast that names the skipped files", async () => {
  await enqueueAndWaitForResult(MAX_FILES_PER_UPLOAD + 2);

  expect(toastError).not.toHaveBeenCalled();
  expect(toastSuccess).not.toHaveBeenCalled();
  expect(toastWarning).toHaveBeenCalledTimes(1);
  const [message, options] = toastWarning.mock.calls[0];
  expect(message).toBe(
    `Uploaded ${MAX_FILES_PER_UPLOAD} files. 2 files were skipped. You can upload up to ${MAX_FILES_PER_UPLOAD} at a time.`
  );
  expect(Number.isFinite(options.duration)).toBe(true);
  expect(options.closeButton).toBe(true);
});

test("an upload over the card limit offers Upgrade, which opens the plan page in the app", async () => {
  finalizeResult = {
    success: false,
    error: "Card limit reached",
    errorCode: "CARD_LIMIT_REACHED",
  };
  await enqueueAndWaitForResult(1);

  expect(toastError).toHaveBeenCalledTimes(1);
  const [message, options] = toastError.mock.calls[0];
  expect(message).toBe("Free card limit reached");
  expect(options.action.label).toBe("Upgrade");
  options.action.onClick();
  expect(router.history.location.href).toBe("/settings/plan");
});

function pasteFile() {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: files(1), items: [], types: ["Files"] },
  });
  document.body.dispatchEvent(event);
  return event;
}

test("a pasted file uploads as a new card", async () => {
  await act(async () => pasteFile());
  for (let step = 0; step < 100 && resultToasts().length === 0; step += 1) {
    await act(async () => jest.advanceTimersByTime(100));
  }

  expect(globalThis.fetch).toHaveBeenCalled();
});

test("a paste the open card claims never uploads", async () => {
  const claimed: ClipboardEvent[] = [];
  const release = claimPaste((event) => {
    claimed.push(event);
    return true;
  });

  await act(async () => pasteFile());
  await act(async () => jest.advanceTimersByTime(1000));

  expect(claimed).toHaveLength(1);
  expect(globalThis.fetch).not.toHaveBeenCalled();
  release();
});

test("a paste the card passes on still uploads", async () => {
  const release = claimPaste(() => false);

  await act(async () => pasteFile());
  for (let step = 0; step < 100 && resultToasts().length === 0; step += 1) {
    await act(async () => jest.advanceTimersByTime(100));
  }

  release();
  expect(globalThis.fetch).toHaveBeenCalled();
});
