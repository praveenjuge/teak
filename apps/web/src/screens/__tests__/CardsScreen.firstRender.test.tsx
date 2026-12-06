import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { CardsScreen } = await import("../CardsScreen");
const { libraryUrlProps } = await import("./helpers/libraryUrl");
const { ComposerProvider } = await import(
  "../../components/forms/ComposerProvider"
);

function SignedInLibrary() {
  return (
    <CardsScreen
      {...libraryUrlProps()}
      onCloseCard={() => undefined}
      onOpenCard={() => undefined}
      selectedCardId={null}
      view="all"
    />
  );
}

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("goes from loading to the cards without showing an empty library", async () => {
  transport.seed("getVaultSetup", { status: "ready", startedAt: null });
  transport.seed("listFolders", { items: [] });
  transport.seed("getMe", {
    data: { id: "user_a", email: "a@example.com", canCreateCard: true },
  });

  const composersMounted: Element[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node instanceof Element) {
          composersMounted.push(
            ...(node.matches("[data-new-note-composer]") ? [node] : []),
            ...node.querySelectorAll("[data-new-note-composer]")
          );
        }
      }
    }
  }).observe(container, { childList: true, subtree: true });

  root = createRoot(container);
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <ComposerProvider>
            <SignedInLibrary />
          </ComposerProvider>
        </transport.Provider>
      </TestRouter>
    )
  );

  await act(() =>
    transport.reply("cards:searchCardsPaginated", {
      continueCursor: "end",
      isDone: true,
      page: [
        {
          _creationTime: 1,
          _id: "card_1",
          content: "Less, but better.",
          createdAt: 1,
          isFavorited: false,
          tags: [],
          type: "quote",
          updatedAt: 1,
          userId: "user_1",
        },
      ],
    })
  );

  expect(container.querySelector('[data-card-id="card_1"]')).not.toBeNull();
  expect(new Set(composersMounted).size).toBe(1);
});
