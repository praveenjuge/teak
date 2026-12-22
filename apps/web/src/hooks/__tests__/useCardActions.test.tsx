import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface Write {
  body?: {
    cardIds?: string[];
    isPinned?: boolean;
    items?: { cardId: string }[];
    operation?: string;
  };
  params?: { cardId?: string };
  path: string;
}
const writes: Write[] = [];
let refuse: ((args: Write) => boolean) | null = null;
const write = (args: Write) => {
  writes.push(args);
  if (refuse?.(args)) {
    return Promise.reject(new Error("refused"));
  }
  const items = args.body?.items;
  return Promise.resolve(
    items
      ? {
          failedIds: [],
          results: items.map(({ cardId }) => ({ cardId, status: "success" })),
        }
      : null
  );
};
const operationOf = ({ body, path }: Write) => body?.operation ?? path;
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall((call) =>
  write({ ...(call.args as Omit<Write, "path">), path: call.path })
);

interface ToastCall {
  action?: () => void;
  duration?: number;
  kind: "error" | "loading" | "message" | "success";
  message: string;
}
const toasts: ToastCall[] = [];
const record =
  (kind: ToastCall["kind"]) =>
  (
    message: string,
    options?: { action?: { onClick: () => void }; duration?: number }
  ) => {
    toasts.push({
      action: options?.action?.onClick,
      duration: options?.duration,
      kind,
      message,
    });
  };
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(record("message"), {
    error: record("error"),
    loading: record("loading"),
    success: record("success"),
  }),
}));

const events: { name: string; properties: unknown }[] = [];
const realAnalytics = await import("@teak/shared/analytics");
mock.module("@teak/shared/analytics", () => ({
  ...realAnalytics,
  captureEvent: (name: string, properties: unknown) => {
    events.push({ name, properties });
  },
}));

let pinnedNow: { id: string; isPinned: boolean }[] = [];

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCardActions } = await import("../useCardActions");
const { cardQueries } = await import("@/lib/queries/cards");

let root: Root | undefined;
let actions = {} as ReturnType<typeof useCardActions>;

function Harness() {
  actions = useCardActions();
  return null;
}

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  writes.length = 0;
  toasts.length = 0;
  events.length = 0;
  refuse = null;
  pinnedNow = [];
});

async function render() {
  transport.client.setQueryData(cardQueries.pinned().queryKey, {
    items: pinnedNow,
  } as never);
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <transport.Provider>
        <Harness />
      </transport.Provider>
    )
  );
}

const card = (extra: Record<string, unknown> = {}) =>
  ({
    id: "card_a",
    content: "",
    createdAt: 1,
    type: "link",
    updatedAt: 1,
    userId: "user_a",
    ...extra,
  }) as never;

const film = (extra: Record<string, unknown> = {}) =>
  card({
    linkCategory: "movie",
    ...extra,
  });

test("Undo after archiving a pinned card pins it again where it was", async () => {
  pinnedNow = [
    { id: "card_first", isPinned: true },
    { id: "card_a", isPinned: true },
    { id: "card_last", isPinned: true },
  ];
  await render();
  await act(async () => {
    await Effect.runPromise(actions.run("archive", card({ isPinned: true })));
  });
  await act(async () => {
    toasts[0]?.action?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(writes).toEqual([
    {
      body: { items: [{ cardId: "card_a" }], operation: "archive" },
      path: "bulkCards",
    },
    {
      body: { items: [{ cardId: "card_a" }], operation: "unarchive" },
      path: "bulkCards",
    },
    {
      body: { isPinned: true },
      params: { cardId: "card_a" },
      path: "setCardPinned",
    },
    {
      body: { cardIds: ["card_first", "card_a", "card_last"] },
      path: "reorderPinnedCards",
    },
  ]);
});

test("Undo after archiving an unpinned card doesn't pin it", async () => {
  pinnedNow = [{ id: "card_first", isPinned: true }];
  await render();
  await act(async () => {
    await Effect.runPromise(actions.run("archive", card()));
  });
  await act(async () => {
    toasts[0]?.action?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(writes.map(operationOf)).toEqual(["archive", "unarchive"]);
});

test("a card the server refuses says so, and Retry tries it again", async () => {
  await render();
  refuse = () => true;
  let happened = true;
  await act(async () => {
    happened = await Effect.runPromise(actions.run("archive", card()));
  });
  expect(happened).toBe(false);
  expect(toasts).toMatchObject([
    { kind: "error", message: "Couldn't archive these cards" },
  ]);
  refuse = null;
  await act(async () => {
    toasts[0]?.action?.();
    await Promise.resolve();
  });
  expect(writes.map(operationOf)).toEqual(["archive", "archive"]);
});

test("a done mark the server refuses says so", async () => {
  await render();
  refuse = () => true;
  await act(async () => {
    await Effect.runPromise(actions.run("done", film({ completedAt: 5 })));
  });
  expect(writes.map(operationOf)).toEqual(["unmarkCardDone"]);
  expect(toasts).toMatchObject([
    { kind: "error", message: "Couldn't update. Try again." },
  ]);
  expect(events).toEqual([]);
});

test("deleting cards forever counts them in one toast, and names a failure", async () => {
  await render();
  refuse = (args) => args.params?.cardId === "card_b";
  let result = { deletedCount: 0, failedIds: [] as string[] };
  await act(async () => {
    result = await Effect.runPromise(
      actions.deleteForever(["card_a", "card_b", "card_c"])
    );
  });
  expect(result.deletedCount).toBe(2);
  expect(result.failedIds).toEqual(["card_b"]);
  expect(toasts).toMatchObject([
    { kind: "message", message: "2 cards permanently deleted" },
    { kind: "error", message: "Failed to permanently delete card" },
  ]);
});
