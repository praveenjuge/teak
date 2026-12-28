import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const { act } = await import("@/__tests__/helpers/page");
const { keepPlainEditor, mountComposer, pressSave, type } = await import(
  "./composerHarness"
);
keepPlainEditor();

interface PendingSave {
  content: string;
  resolve: () => void;
}
const pendingSaves: PendingSave[] = [];
const createCard = mock(
  (args: { content: string }) =>
    new Promise((resolve) => {
      pendingSaves.push({
        content: args.content,
        resolve: () => resolve({ cardId: args.content, status: "created" }),
      });
    })
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const answerCalls = () => {
  transport.seed("getMe", {
    data: { id: "user_a", email: "a@example.com", canCreateCard: true },
  });
  transport.onCall((call) =>
    call.kind === "mutation"
      ? createCard(call.args.body as { content: string })
      : Effect.succeed(null)
  );
};
answerCalls();
mock.module("@/components/ui/toast", () => ({
  toast: {
    error: mock(),
    loading: mock(() => "toast-id"),
    success: mock(),
  },
}));
// A save waits for these; loaded here so a slow import can't outlast settle().
const { markdownTools } = await import("@/lib/markdownLater");
await Effect.runPromise(markdownTools);

let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      // A save left waiting would hold the next test's writes behind it.
      for (const save of pendingSaves) {
        save.resolve();
      }
      yield* act(() =>
        Effect.gen(function* () {
          root?.close();
          yield* transport.settle();
        })
      );
      root = undefined;
      document.body.innerHTML = "";
      pendingSaves.length = 0;
      createCard.mockClear();
      transport.reset();
      answerCalls();
    })
  )
);

it.live(
  "saves a second note with the shortcut while the first is still saving",
  () =>
    Effect.gen(function* () {
      root = yield* mountComposer(transport);

      yield* type(transport, "first note");
      yield* pressSave(transport);
      expect(pendingSaves.map((save) => save.content)).toEqual(["first note"]);

      yield* type(transport, "second note");
      yield* pressSave(transport);
      expect(pendingSaves.map((save) => save.content)).toEqual(["first note"]);
      yield* act(() =>
        Effect.gen(function* () {
          pendingSaves[0]?.resolve();
          yield* transport.settle();
        })
      );
      expect(pendingSaves.map((save) => save.content)).toEqual([
        "first note",
        "second note",
      ]);

      yield* act(() =>
        Effect.gen(function* () {
          pendingSaves[1]?.resolve();
          yield* transport.settle();
        })
      );
    })
);

it.live("never submits the same note twice", () =>
  Effect.gen(function* () {
    root = yield* mountComposer(transport);

    yield* type(transport, "only once");
    yield* pressSave(transport, 2);
    expect(createCard).toHaveBeenCalledTimes(1);
  })
);
