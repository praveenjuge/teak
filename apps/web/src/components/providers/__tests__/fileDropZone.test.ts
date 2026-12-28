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
// The upload's own code loads on first use; load it now so a slow first
// import doesn't outlast the fake-timer loop below.
await import("@/lib/upload/uploadFile");
const { claimPaste, runFileDropZone } = await import("../fileDropZone");
const { runUploads } = await import("@/lib/upload/uploads");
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

function pasteFile() {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: files(1), items: [], types: ["Files"] },
  });
  document.body.dispatchEvent(event);
  return event;
}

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
