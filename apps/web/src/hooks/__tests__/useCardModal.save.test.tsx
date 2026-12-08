import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let write = mock(async (_args: unknown) => null as unknown);
// The real hooks, over a fake app API: every write goes to `write`. Writes
// go out one at a time, so one a test leaves waiting is let go after it.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const waiting = new Set<() => void>();
transport.onCall(
  (call) =>
    new Promise((resolve, reject) => {
      const letGo = () => resolve(null);
      waiting.add(letGo);
      write(call.args)
        .then(resolve, reject)
        .finally(() => waiting.delete(letGo));
    })
);

mock.module("@/components/ui/toast", () => ({
  toast: { error: () => undefined, success: () => undefined },
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCardModal } = await import("../useCardModal");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  while (waiting.size > 0) {
    for (const letGo of waiting) {
      letGo();
    }
    waiting.clear();
    await act(transport.settle);
  }
});

const card = {
  id: "card_a",
  content: "Hello",
  createdAt: 1,
  notes: "Old note",
  type: "text",
  updatedAt: 1,
  userId: "user_a",
} as never;

async function renderHook() {
  let hook = {} as ReturnType<typeof useCardModal>;
  function Harness() {
    hook = useCardModal("card_a", { card });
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

test("a save with nothing to write succeeds", async () => {
  write = mock(async () => null);
  const hook = await renderHook();
  await expect(hook().saveChanges({ silent: true })).resolves.toBe(true);
  expect(write).not.toHaveBeenCalled();
});

test("a failed write reports failure and keeps the edit unsaved", async () => {
  write = mock(() => Promise.reject(new Error("offline")));
  const logError = console.error;
  console.error = () => undefined;
  const hook = await renderHook();
  await act(() => hook().updateNotes("New note"));
  let saved: boolean | undefined;
  await act(async () => {
    saved = await hook().saveChanges({ silent: true });
  });
  console.error = logError;
  expect(saved).toBe(false);
  expect(hook().hasUnsavedChanges).toBe(true);
  expect(hook().saveState).toBe("error");
  expect(hook().getCurrentValue("notes")).toBe("New note");
});

test("a successful write reports success", async () => {
  write = mock(async () => null);
  const hook = await renderHook();
  await act(() => hook().updateNotes("New note"));
  let saved: boolean | undefined;
  await act(async () => {
    saved = await hook().saveChanges({ silent: true });
  });
  expect(saved).toBe(true);
  expect(write).toHaveBeenCalledWith({
    body: { notes: "New note" },
    params: { cardId: "card_a" },
  });
});

const cardB = {
  id: "card_b",
  content: "Other",
  createdAt: 2,
  type: "text",
  updatedAt: 2,
  userId: "user_a",
} as never;

async function renderSwitchable() {
  let hook = {} as ReturnType<typeof useCardModal>;
  let open: { id: string; card: never } = { id: "card_a", card };
  function Harness() {
    hook = useCardModal(open.id, { card: open.card });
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
  return {
    hook: () => hook,
    openCardB: () => {
      open = { id: "card_b", card: cardB };
      return act(() =>
        root?.render(
          <transport.Provider>
            <Harness />
          </transport.Provider>
        )
      );
    },
  };
}

test("moving to another card sends the edit it hadn't saved yet", async () => {
  write = mock(async () => null);
  const { hook, openCardB } = await renderSwitchable();
  await act(() => hook().updateNotes("Typed, then a tag was clicked"));

  await openCardB();

  expect(write).toHaveBeenCalledWith({
    body: { notes: "Typed, then a tag was clicked" },
    params: { cardId: "card_a" },
  });
  expect(hook().hasUnsavedChanges).toBe(false);
});

test("closing the dialog sends the edit it hadn't saved yet", async () => {
  write = mock(async () => null);
  const { hook } = await renderSwitchable();
  await act(() => hook().updateNotes("Typed, then Back"));

  await act(() => root?.unmount());
  root = undefined;

  expect(write).toHaveBeenCalledWith({
    body: { notes: "Typed, then Back" },
    params: { cardId: "card_a" },
  });
});

test("a save that fails after moving on leaves the new card's state alone", async () => {
  const rejects: ((error: Error) => void)[] = [];
  write = mock(
    () =>
      new Promise((_resolve, reject) => {
        rejects.push(reject);
      })
  );
  const logError = console.error;
  console.error = () => undefined;
  const { hook, openCardB } = await renderSwitchable();
  await act(() => hook().updateNotes("New note"));
  let saved: Promise<boolean> | undefined;
  await act(() => {
    saved = hook().saveChanges({ silent: true });
  });

  await openCardB();
  await act(async () => {
    for (const reject of rejects) {
      reject(new Error("offline"));
    }
    await saved;
  });
  console.error = logError;

  expect(hook().saveState).not.toBe("error");
});

test("leaving sends every edited field even when one is refused", async () => {
  write = mock((args: { body?: Record<string, unknown> }) =>
    args.body?.content === undefined
      ? Promise.resolve(null)
      : Promise.reject(new Error("refused"))
  ) as typeof write;
  const { hook, openCardB } = await renderSwitchable();
  await act(() => {
    hook().updateContent("Hello there");
    hook().updateNotes("Kept note");
  });

  await openCardB();
  await act(() => Promise.resolve());

  expect(write).toHaveBeenCalledWith({
    body: { notes: "Kept note" },
    params: { cardId: "card_a" },
  });
});

test("a save finishing for a card left behind keeps the open card's save going", async () => {
  const pending: (() => void)[] = [];
  write = mock(
    () => new Promise((resolve) => pending.push(() => resolve(null)))
  );
  const { hook, openCardB } = await renderSwitchable();
  await act(() => hook().updateNotes("A's note"));
  let savedA: Promise<boolean> | undefined;
  await act(() => {
    savedA = hook().saveChanges({ silent: true });
  });
  await openCardB();
  await act(() => hook().updateNotes("B's note"));
  await act(() => {
    void hook().saveChanges({ silent: true });
  });

  await act(async () => {
    pending[0]?.();
    await savedA;
  });

  expect(hook().saveState).toBe("saving");
});

test("edits sent on leaving a card count as saving until they land", async () => {
  const pending: (() => void)[] = [];
  write = mock(
    () => new Promise((resolve) => pending.push(() => resolve(null)))
  );
  const { hook, openCardB } = await renderSwitchable();
  await act(() => hook().updateNotes("Sent on the way out"));

  await openCardB();
  expect(hook().saveState).toBe("saving");

  await act(async () => {
    for (const resolve of pending) {
      resolve();
    }
    await Promise.resolve();
  });
  expect(hook().saveState).not.toBe("saving");
});

const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

test("a second save keeps 'Saved' up for its own full time", async () => {
  write = mock(async () => null);
  const { hook, openCardB } = await renderSwitchable();
  await act(() => hook().updateNotes("A's note"));
  await act(async () => {
    await hook().saveChanges({ silent: true });
  });
  expect(hook().saveState).toBe("saved");
  await wait(1500);

  await openCardB();
  await act(() => hook().updateNotes("B's note"));
  await act(async () => {
    await hook().saveChanges({ silent: true });
  });
  // The first save's timer would have run out here.
  await wait(800);
  expect(hook().saveState).toBe("saved");
  await wait(1400);
  expect(hook().saveState).toBe("idle");
});

test("closing the tab mid-edit asks first and sends the latest text", async () => {
  write = mock(async () => null);
  const hook = await renderHook();
  for (const text of ["N", "Ne", "New", "New n", "New note"]) {
    await act(() => hook().updateNotes(text));
  }
  const leaving = new Event("beforeunload", { cancelable: true });
  await act(() => {
    window.dispatchEvent(leaving);
  });
  expect(leaving.defaultPrevented).toBe(true);
  expect(write).toHaveBeenCalledWith({
    body: { notes: "New note" },
    params: { cardId: "card_a" },
  });
});
