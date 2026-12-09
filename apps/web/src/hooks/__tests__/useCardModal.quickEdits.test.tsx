import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface Write {
  body?: Record<string, unknown>;
  params?: { cardId: string };
}
const writes: Write[] = [];
const settles: Array<() => void> = [];
const write = (args: unknown) => {
  writes.push(args as Write);
  return new Promise<null>((resolve) => settles.push(() => resolve(null)));
};
// The real hooks, over a fake app API: every write goes to `write`.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
// Opening a card records it for Recently opened, apart from the edits.
const opened: unknown[] = [];
transport.onCall((call) => {
  if (call.path === "recordCardOpened") {
    opened.push(call.args);
    return Promise.resolve(null);
  }
  return write(call.args);
});

const notices: string[] = [];
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign((message: string) => notices.push(message), {
    error: (message: string) => notices.push(message),
    success: () => undefined,
  }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCardModal } = await import("../useCardModal");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  writes.length = 0;
  settles.length = 0;
  notices.length = 0;
  opened.length = 0;
});

const baseCard = {
  id: "card_a",
  content: "Hello",
  createdAt: 1,
  type: "text",
  updatedAt: 1,
  userId: "user_a",
};

async function renderHook(card: Record<string, unknown>) {
  let hook = {} as ReturnType<typeof useCardModal>;
  function Harness() {
    hook = useCardModal("card_a", { card: card as never });
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <transport.Provider>
        <Harness />
      </transport.Provider>
    )
  );
  return () => hook;
}

// Writes go out one at a time, a tick after they're made.
const settleAll = () =>
  act(async () => {
    await transport.settle();
    for (const settle of settles.splice(0)) {
      settle();
    }
    await Promise.resolve();
  });

test("opening a card records it once", async () => {
  await renderHook({ ...baseCard, tags: [] });
  await act(() => transport.settle());
  expect(opened).toEqual([{ params: { cardId: "card_a" } }]);
});

test("an emptied note isn't saved, and the card keeps its text", async () => {
  const hook = await renderHook({ ...baseCard, tags: [] });
  await act(() => hook().updateContent(" \n "));
  expect(hook().hasUnsavedChanges).toBe(false);
  await act(async () => {
    await hook().saveChanges({ silent: true });
  });
  expect(writes).toEqual([]);
});

test("a note with text still saves", async () => {
  const hook = await renderHook({ ...baseCard, tags: [] });
  await act(() => hook().updateContent("Hello there"));
  expect(hook().hasUnsavedChanges).toBe(true);
  const saving = act(async () => {
    await hook().saveChanges({ silent: true });
  });
  await settleAll();
  await saving;
  expect(writes).toEqual([
    { body: { content: "Hello there" }, params: { cardId: "card_a" } },
  ]);
});
