import { afterEach, beforeEach, expect, jest, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const realSonner = await import("@/components/ui/toast");

let finalizeResult: Record<string, unknown>;
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { refused } = await import("@/__tests__/helpers/v1Refusal");
const transport = await createAppTransport();
transport.onCall((call) => {
  if (call.path === "createUpload") {
    return Effect.succeed({
      fileKey: "upload-key",
      uploadUrl: "https://uploads.test/file",
    });
  }
  if (finalizeResult.success) {
    return Effect.succeed({
      cardId: finalizeResult.cardId,
      status: "created",
    });
  }
  return Effect.fail(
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

const { act, openPage } = await import("@/__tests__/helpers/page");
const { testRouter } = await import("@/__tests__/helpers/router");
const { MAX_FILES_PER_UPLOAD } = await import("@teak/shared");
// The upload's own code loads on first use; load it now so a slow first
// import doesn't outlast the fake-timer loop below.
await import("@/lib/upload/uploadFile");
const { claimPaste, runFileDropZone } = await import("../fileDropZone");
const { enqueueFiles, runUploads } = await import("@/lib/upload/uploads");
const { routerAtom } = await import("@/lib/routerAtom");

const realFetch = globalThis.fetch;
let root: Page | undefined;
let router: ReturnType<typeof testRouter>;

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

const enqueueAndWaitForResult = Effect.fnUntraced(function* (count: number) {
  yield* act(() => root?.run(enqueueFiles(files(count))));
  for (let step = 0; step < 100 && resultToasts().length === 0; step += 1) {
    yield* act(() => Effect.sync(() => jest.advanceTimersByTime(100)));
  }
});

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      finalizeResult = { success: true, cardId: "card-1" };
      for (const toastMock of [toastError, toastSuccess, toastWarning]) {
        toastMock.mockClear();
      }
      jest.useFakeTimers();
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(null, { status: 200 }))
      ) as unknown as typeof fetch;
      const container = document.createElement("div");
      document.body.append(container);
      root = openPage(container, transport.client);
      router = testRouter();
      yield* act(() => {
        transport.client.registry.set(routerAtom, router.router);
        root?.run(Effect.andThen(runUploads, runFileDropZone));
      });
    })
  )
);

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      globalThis.fetch = realFetch;
      jest.useRealTimers();
    })
  )
);

it.live(
  "picking too many files ends in one closing toast that names the skipped files",
  () =>
    Effect.gen(function* () {
      yield* enqueueAndWaitForResult(MAX_FILES_PER_UPLOAD + 2);

      expect(toastError).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(toastWarning).toHaveBeenCalledTimes(1);
      const [message, options] = toastWarning.mock.calls[0];
      expect(message).toBe(
        `Uploaded ${MAX_FILES_PER_UPLOAD} files. 2 files were skipped. You can upload up to ${MAX_FILES_PER_UPLOAD} at a time.`
      );
      expect(Number.isFinite(options.duration)).toBe(true);
      expect(options.closeButton).toBe(true);
    })
);

it.live(
  "an upload over the card limit offers Upgrade, which opens the plan page in the app",
  () =>
    Effect.gen(function* () {
      finalizeResult = {
        success: false,
        error: "Card limit reached",
        errorCode: "CARD_LIMIT_REACHED",
      };
      yield* enqueueAndWaitForResult(1);

      expect(toastError).toHaveBeenCalledTimes(1);
      const [message, options] = toastError.mock.calls[0];
      expect(message).toBe("Free card limit reached");
      expect(options.action.label).toBe("Upgrade");
      options.action.onClick();
      expect(router.href()).toBe("/settings/plan");
    })
);

function pasteFile() {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: files(1), items: [], types: ["Files"] },
  });
  document.body.dispatchEvent(event);
  return event;
}

it.live("a pasted file uploads as a new card", () =>
  Effect.gen(function* () {
    yield* act(() => Effect.sync(() => pasteFile()));
    for (let step = 0; step < 100 && resultToasts().length === 0; step += 1) {
      yield* act(() => Effect.sync(() => jest.advanceTimersByTime(100)));
    }

    expect(globalThis.fetch).toHaveBeenCalled();
  })
);

it.live("a paste the open card claims never uploads", () =>
  Effect.gen(function* () {
    const claimed: ClipboardEvent[] = [];
    const release = claimPaste((event) => {
      claimed.push(event);
      return true;
    });

    yield* act(() => Effect.sync(() => pasteFile()));
    yield* act(() => Effect.sync(() => jest.advanceTimersByTime(1000)));

    expect(claimed).toHaveLength(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    release();
  })
);

it.live("a paste the card passes on still uploads", () =>
  Effect.gen(function* () {
    const release = claimPaste(() => false);

    yield* act(() => Effect.sync(() => pasteFile()));
    for (let step = 0; step < 100 && resultToasts().length === 0; step += 1) {
      yield* act(() => Effect.sync(() => jest.advanceTimersByTime(100)));
    }

    release();
    expect(globalThis.fetch).toHaveBeenCalled();
  })
);
