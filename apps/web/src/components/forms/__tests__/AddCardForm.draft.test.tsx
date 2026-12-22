import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { keepPlainEditor, mountComposer, pressSave, textarea, type } =
  await import("./composerHarness");
keepPlainEditor();

interface SaveArgs {
  content: string;
  trashedDuplicate?: string;
}
let nextOutcome: (args: SaveArgs) => unknown = () => ({
  cardId: "card_new",
  status: "created",
});
const createCard = mock((args: SaveArgs) => Promise.resolve(nextOutcome(args)));
// The real hooks, over a fake app API: the signed-in account can save cards,
// and every mutation answers with `createCard`.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const answerAsSignedIn = () => {
  transport.seed("getMe", {
    data: { id: "user_a", email: "a@example.com", canCreateCard: true },
  });
  transport.onCall((call) =>
    call.kind === "mutation"
      ? createCard(call.args.body as SaveArgs)
      : Promise.resolve(null)
  );
};
const toast = {
  error: mock(),
  info: mock(),
  loading: mock(() => "toast-id"),
  success: mock(),
};
mock.module("@/components/ui/toast", () => ({ toast }));
// A save waits for these; loaded here so a slow import can't outlast settle().
const { markdownTools } = await import("@/lib/markdownLater");
await Effect.runPromise(markdownTools);
const { composerDraftKey } = await import("../../../lib/composerDraft");

const DRAFT_KEY = composerDraftKey("user_a");
let root: Root | undefined;

beforeEach(() => {
  answerAsSignedIn();
  window.localStorage.clear();
  nextOutcome = () => ({ cardId: "card_new", status: "created" });
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    await transport.settle();
  });
  root = undefined;
  document.body.innerHTML = "";
  createCard.mockClear();
  transport.reset();
  for (const fn of Object.values(toast)) {
    fn.mockClear();
  }
});

const mount = async () => {
  root = await mountComposer(transport);
};

const leaveIsBlocked = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

test("keeps the draft through a reload, for the signed-in account", async () => {
  await mount();
  await type(transport, "Half a thought");
  expect(window.localStorage.getItem(DRAFT_KEY)).toBe("Half a thought");

  await act(() => root?.unmount());
  await mount();
  expect(textarea().value).toBe("Half a thought");
  // Stored, so closing the tab doesn't need to ask.
  expect(leaveIsBlocked()).toBe(false);
});

test("keeps the draft when another composer takes the first one's place", async () => {
  await mount();
  await type(transport, "Half a thought");
  const first = root;
  await mount();
  expect(
    [...document.querySelectorAll("textarea")].map(({ value }) => value)
  ).toEqual(["Half a thought", "Half a thought"]);
  await act(() => first?.unmount());
});

test("forgets the draft once it's saved or emptied", async () => {
  window.localStorage.setItem(DRAFT_KEY, "Ready to save");
  await mount();
  expect(textarea().value).toBe("Ready to save");

  await pressSave(transport);
  expect(createCard).toHaveBeenCalledTimes(1);
  expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();

  await type(transport, "Second try");
  await type(transport, "");
  expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
});

test("asks before the tab closes when the browser can't keep the draft", async () => {
  const storage = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    },
  });
  try {
    await mount();
    expect(leaveIsBlocked()).toBe(false);
    await type(transport, "Only in this tab");
    expect(leaveIsBlocked()).toBe(true);
  } finally {
    if (storage) {
      Object.defineProperty(window, "localStorage", storage);
    }
  }
});

test("a link in Trash isn't saved again, and the toast offers to restore it", async () => {
  nextOutcome = (args) =>
    args.trashedDuplicate === "restore"
      ? {
          cardId: "card_trashed",
          resaved: true,
          status: "created",
          wasTrashed: true,
        }
      : { cardId: "card_trashed", status: "inTrash" };
  await mount();
  await type(transport, "https://example.com/trashed");
  await pressSave(transport);

  expect(createCard.mock.calls[0]?.[0]).toMatchObject({
    content: "https://example.com/trashed",
    trashedDuplicate: "report",
  });
  expect(toast.success).not.toHaveBeenCalled();
  const [message, options] = toast.info.mock.calls[0] as unknown as [
    string,
    { action: { label: string; onClick: () => void } },
  ];
  expect(message).toBe("This link is in Trash");
  expect(options.action.label).toBe("Restore");
  expect(textarea().value).toBe("https://example.com/trashed");

  await act(async () => {
    options.action.onClick();
    await transport.settle();
  });
  expect(createCard.mock.calls[1]?.[0]).toMatchObject({
    content: "https://example.com/trashed",
    trashedDuplicate: "restore",
  });
  expect(toast.success.mock.calls[0]?.[0]).toBe(
    "Restored from Trash · Moved to the top"
  );
  expect(textarea().value).toBe("");
});
