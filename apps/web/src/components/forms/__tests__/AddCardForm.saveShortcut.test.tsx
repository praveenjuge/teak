import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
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
      : Promise.resolve(null)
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

let root: Root | undefined;

afterEach(async () => {
  // A save left waiting would hold the next test's writes behind it.
  for (const save of pendingSaves) {
    save.resolve();
  }
  await act(async () => {
    root?.unmount();
    await transport.settle();
  });
  root = undefined;
  document.body.innerHTML = "";
  pendingSaves.length = 0;
  createCard.mockClear();
  transport.reset();
  answerCalls();
});

test("saves a second note with the shortcut while the first is still saving", async () => {
  root = await mountComposer(transport);

  await type(transport, "first note");
  await pressSave(transport);
  expect(pendingSaves.map((save) => save.content)).toEqual(["first note"]);

  await type(transport, "second note");
  await pressSave(transport);
  expect(pendingSaves.map((save) => save.content)).toEqual(["first note"]);
  await act(async () => {
    pendingSaves[0]?.resolve();
    await transport.settle();
  });
  expect(pendingSaves.map((save) => save.content)).toEqual([
    "first note",
    "second note",
  ]);

  await act(async () => {
    pendingSaves[1]?.resolve();
    await transport.settle();
  });
});

test("never submits the same note twice", async () => {
  root = await mountComposer(transport);

  await type(transport, "only once");
  await pressSave(transport, 2);
  expect(createCard).toHaveBeenCalledTimes(1);
});
