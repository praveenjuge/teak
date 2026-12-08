import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let save = mock(async (_args: unknown) => ({}) as unknown);
const { TestRouter } = await import("@/__tests__/helpers/router");
// The real hooks, over a fake API: `saveCardPdf` answers with `save`.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall((call) => save(call.args));

const events: unknown[][] = [];
const realAnalytics = await import("@teak/shared/analytics");
mock.module("@teak/shared/analytics", () => ({
  ...realAnalytics,
  captureEvent: (...args: unknown[]) => {
    events.push(args);
  },
}));
const toasts: { kind: string; message: string; open?: () => void }[] = [];
const realSonner = await import("@/components/ui/toast");
mock.module("@/components/ui/toast", () => ({
  ...realSonner,
  toast: Object.assign(() => undefined, {
    error: (message: string) => {
      toasts.push({ kind: "error", message });
    },
    success: (
      message: string,
      options?: { action?: { label: string; onClick: () => void } }
    ) => {
      toasts.push({ kind: "success", message, open: options?.action?.onClick });
    },
  }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useSaveLinkedPdf } = await import("../useSaveLinkedPdf");

let root: Root | undefined;
let hook = {} as ReturnType<typeof useSaveLinkedPdf>;
const opened: string[] = [];

function Harness() {
  hook = useSaveLinkedPdf((cardId) => opened.push(cardId));
  return null;
}

const render = async () => {
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <Harness />
        </transport.Provider>
      </TestRouter>
    )
  );
};

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  toasts.length = 0;
  events.length = 0;
  opened.length = 0;
});

test("a second click while saving makes one request", async () => {
  let finish: (value: unknown) => void = () => undefined;
  save = mock(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await render();

  let first: Promise<void> | undefined;
  await act(() => {
    first = hook.save("card_a");
  });
  expect(hook.isSaving("card_a")).toBe(true);
  await act(() => hook.save("card_a"));
  await act(async () => {
    finish({ cardId: "doc_1", created: true });
    await first;
  });

  expect(save).toHaveBeenCalledTimes(1);
  expect(hook.isSaving("card_a")).toBe(false);
});

test("two cards saving at once each stay saving until their own save ends", async () => {
  const finishers = new Map<string, (value: unknown) => void>();
  save = mock(
    (args: unknown) =>
      new Promise((resolve) => {
        finishers.set(
          (args as { params: { cardId: string } }).params.cardId,
          resolve
        );
      })
  );
  await render();

  let firstSave: Promise<void> | undefined;
  await act(() => {
    firstSave = hook.save("card_a");
  });
  let secondSave: Promise<void> | undefined;
  await act(() => {
    secondSave = hook.save("card_b");
  });
  await act(async () => {
    finishers.get("card_b")?.({ cardId: "doc_b", created: true });
    await secondSave;
  });

  expect(hook.isSaving("card_a")).toBe(true);
  expect(hook.isSaving("card_b")).toBe(false);
  await act(async () => {
    finishers.get("card_a")?.({ cardId: "doc_a", created: true });
    await firstSave;
  });
  expect(hook.isSaving("card_a")).toBe(false);
});

test("a dropped connection says try again", async () => {
  save = mock(() => Promise.reject(new Error("Connection lost")));
  await render();

  await act(() => hook.save("card_a"));

  expect(toasts).toEqual([
    { kind: "error", message: "Couldn't save the PDF. Try again." },
  ]);
});
