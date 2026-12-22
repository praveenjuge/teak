import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Deferred, Effect } from "effect";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const React = await import("react");
const { act } = React;
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.seed("getMe", {
  data: { id: "user_a", email: "a@example.com", canCreateCard: true },
});
const saves: unknown[] = [];
transport.onCall((call) => {
  saves.push((call.args.body as { content: string }).content);
  return Promise.resolve({ cardId: "card_new", status: "created" });
});

// The tools' chunk is slow to arrive, as on a first visit's connection.
const realLater = await import("@/lib/markdownLater");
const tools = await Effect.runPromise(realLater.markdownTools);
const arrived = Deferred.makeUnsafe<void>();
mock.module("@/lib/markdownLater", () => ({
  ...realLater,
  loadedMarkdownTools: () => null,
  markdownTools: Deferred.await(arrived).pipe(Effect.as(tools)),
}));
const realTextEditor = await import("@/components/text-editor");
mock.module("@/components/text-editor", () => ({
  ...realTextEditor,
  MarkdownTextEditor: ({ onSaveShortcut }: { onSaveShortcut?: () => void }) => (
    <button onClick={onSaveShortcut} type="button">
      save shortcut
    </button>
  ),
}));

const { createRoot } = await import("react-dom/client");
const { AddCardForm } = await import("../AddCardForm");
const { ComposerProvider } = await import("../ComposerProvider");
const { storeComposerDraft } = await import("@/lib/composerDraft");

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);
afterAll(() => act(() => root.unmount()));

test("saving twice before the Markdown tools arrive saves one note", async () => {
  storeComposerDraft("user_a", "only once");
  await act(() =>
    root.render(
      <TestRouter>
        <transport.Provider>
          <ComposerProvider>
            <AddCardForm />
          </ComposerProvider>
        </transport.Provider>
      </TestRouter>
    )
  );
  await act(transport.settle);

  const save = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "save shortcut"
  );
  await act(async () => {
    save?.click();
    save?.click();
    await transport.settle();
  });
  expect(saves).toEqual([]);

  await act(async () => {
    Effect.runSync(Deferred.succeed(arrived, undefined));
    await transport.settle();
  });
  expect(saves).toEqual(["only once"]);
});
