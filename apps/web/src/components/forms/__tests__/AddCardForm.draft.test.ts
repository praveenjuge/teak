import { afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const { act } = await import("@/__tests__/helpers/page");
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
      : Effect.succeed(null)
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
const { setOfflineJournal } = await import("../../../lib/offlineSync");
const { composerDraftKey } = await import("../../../lib/composerDraft");

const DRAFT_KEY = composerDraftKey("user_a");
let root: Page | undefined;

beforeEach(() => {
  answerAsSignedIn();
  window.localStorage.clear();
  nextOutcome = () => ({ cardId: "card_new", status: "created" });
});

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() =>
        Effect.gen(function* () {
          root?.close();
          yield* transport.settle();
        })
      );
      root = undefined;
      document.body.innerHTML = "";
      createCard.mockClear();
      transport.reset();
      for (const fn of Object.values(toast)) {
        fn.mockClear();
      }
    })
  )
);

const mount = Effect.fnUntraced(function* () {
  root = yield* mountComposer(transport);
});

const leaveIsBlocked = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

it.live("keeps the draft through a reload, for the signed-in account", () =>
  Effect.gen(function* () {
    yield* mount();
    yield* type(transport, "Half a thought");
    expect(window.localStorage.getItem(DRAFT_KEY)).toBe("Half a thought");

    yield* act(() => root?.close());
    yield* mount();
    expect(textarea().value).toBe("Half a thought");
    // Stored, so closing the tab doesn't need to ask.
    expect(leaveIsBlocked()).toBe(false);
  })
);

it.live(
  "keeps the draft when another composer takes the first one's place",
  () =>
    Effect.gen(function* () {
      yield* mount();
      yield* type(transport, "Half a thought");
      const first = root;
      yield* mount();
      expect(
        [...document.querySelectorAll("textarea")].map(({ value }) => value)
      ).toEqual(["Half a thought", "Half a thought"]);
      yield* act(() => first?.close());
    })
);

it.live("forgets the draft once it's saved or emptied", () =>
  Effect.gen(function* () {
    window.localStorage.setItem(DRAFT_KEY, "Ready to save");
    yield* mount();
    expect(textarea().value).toBe("Ready to save");

    yield* pressSave(transport);
    expect(createCard).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();

    yield* type(transport, "Second try");
    yield* type(transport, "");
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
  })
);

it.live(
  "asks before the tab closes when the browser can't keep the draft",
  () =>
    Effect.gen(function* () {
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
      yield* Effect.gen(function* () {
        yield* mount();
        expect(leaveIsBlocked()).toBe(false);
        yield* type(transport, "Only in this tab");
        expect(leaveIsBlocked()).toBe(true);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (storage) {
              Object.defineProperty(window, "localStorage", storage);
            }
          })
        )
      );
    })
);

it.live(
  "a link in Trash isn't saved again, and the toast offers to restore it",
  () =>
    Effect.gen(function* () {
      nextOutcome = (args) =>
        args.trashedDuplicate === "restore"
          ? {
              cardId: "card_trashed",
              resaved: true,
              status: "created",
              wasTrashed: true,
            }
          : { cardId: "card_trashed", status: "inTrash" };
      yield* mount();
      yield* type(transport, "https://example.com/trashed");
      yield* pressSave(transport);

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

      yield* act(() =>
        Effect.gen(function* () {
          options.action.onClick();
          yield* transport.settle();
        })
      );
      expect(createCard.mock.calls[1]?.[0]).toMatchObject({
        content: "https://example.com/trashed",
        trashedDuplicate: "restore",
      });
      expect(toast.success.mock.calls[0]?.[0]).toBe(
        "Restored from Trash · Moved to the top"
      );
      expect(textarea().value).toBe("");
    })
);

it.live(
  "offline, keeps a note the free plan has no room for once the waiting ones sync",
  () =>
    Effect.gen(function* () {
      transport.seed("getMe", {
        data: {
          id: "user_a",
          email: "a@example.com",
          canCreateCard: true,
          cardCount: 198,
          cardLimit: 200,
        },
      });
      const written: unknown[] = [];
      const close = setOfflineJournal({
        waitingCards: Effect.sync(() => written.length),
        write: (event) => Effect.sync(() => void written.push(event)),
      });
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        get: () => false,
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          close();
          Reflect.deleteProperty(navigator, "onLine");
        })
      );
      yield* mount();
      for (const note of ["First", "Second"]) {
        yield* type(transport, note);
        yield* pressSave(transport);
        expect(textarea().value).toBe("");
      }
      yield* type(transport, "Third");
      yield* pressSave(transport);
      expect(written).toHaveLength(2);
      expect(textarea().value).toBe("Third");
      expect(toast.error.mock.calls[0]?.[0]).toContain("limit");
    }).pipe(Effect.scoped)
);
