import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const realConvexReact = await import("convex/react");
const realQueryHooks = await import("@/lib/queryHooks");
mock.module("convex/react", () => ({
  ...realConvexReact,
  useConvex: () => ({}),
  useMutation: () =>
    Object.assign(async () => null, {
      withOptimisticUpdate: () => async () => null,
    }),
  useQuery: () => undefined,
}));
const realCacheHooks = await import("convex-helpers/react/cache/hooks");
mock.module("convex-helpers/react/cache/hooks", () => ({
  ...realCacheHooks,
  useQuery: () => undefined,
}));
const mockedConvexReact = await import("convex/react");
const mockedCacheHooks = await import("convex-helpers/react/cache/hooks");
mock.module("@/lib/queryHooks", () => ({
  ...realQueryHooks,
  useMutation: mockedConvexReact.useMutation,
  useQuery: mockedCacheHooks.useQuery,
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CardModal } = await import("../CardModal");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const card = (extra: Record<string, unknown> = {}) =>
  ({
    _id: "card_1",
    _creationTime: 0,
    content: "",
    createdAt: 0,
    tags: [],
    type: "link",
    updatedAt: 0,
    url: "https://example.com/story",
    userId: "user_1",
    ...extra,
  }) as unknown as ClientCard;

const inCategory = (category: string | undefined, extra = {}) =>
  card({
    ...(category
      ? {
          metadata: {
            linkCategory: {
              category,
              fetchedAt: 1,
              sourceUrl: "https://example.com/story",
            },
          },
        }
      : {}),
    ...extra,
  });

async function render(
  shown: ClientCard,
  runAction: (action: string) => Promise<boolean> = async () => true
) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(() =>
    root?.render(
      <CardModal
        card={shown}
        cardId={shown._id}
        downloadFile={() => undefined}
        getCurrentValue={() => undefined}
        hasUnsavedChanges={false}
        open
        openLink={() => undefined}
        runAction={runAction}
        saveChanges={async () => true}
        saveState="idle"
        tags={{
          addTag: () => undefined,
          removeAiTag: () => undefined,
          removeTag: () => undefined,
          setInput: () => undefined,
          input: "",
        }}
        updateContent={() => undefined}
        updateNotes={() => undefined}
        updateTitle={() => undefined}
      />
    )
  );
}

const doneButton = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) =>
      button.hasAttribute("aria-pressed") &&
      button.getAttribute("aria-label") !== "Favorite" &&
      button.getAttribute("aria-label") !== "Unfavorite"
  );

test.each([
  ["book", "Mark as read", "Marked as read"],
  ["article", "Mark as read", "Marked as read"],
  ["movie", "Mark as watched", "Marked as watched"],
  ["podcast", "Mark as listened", "Marked as listened"],
  ["product", "Mark as bought", "Marked as bought"],
  ["recipe", "Mark as cooked", "Marked as cooked"],
  ["game", "Mark as played", "Marked as played"],
  ["app", "Mark as done", "Marked as done"],
  ["a-category-from-the-future", "Mark as done", "Marked as done"],
  [undefined, "Mark as done", "Marked as done"],
])("a %p link reads %p, then %p once done", async (category, notDone, done) => {
  await render(inCategory(category));
  expect(doneButton()?.getAttribute("aria-label")).toBe(notDone);
  expect(doneButton()?.getAttribute("aria-pressed")).toBe("false");

  await act(() => root?.unmount());
  document.body.innerHTML = "";
  await render(inCategory(category, { completedAt: 1 }));
  expect(doneButton()?.getAttribute("aria-label")).toBe(done);
  expect(doneButton()?.getAttribute("aria-pressed")).toBe("true");
});

test("its caption reads Done, so it can't be taken for the reader's Read", async () => {
  await render(inCategory("article"));
  expect(doneButton()?.textContent).toBe("Done");
  await act(() => root?.unmount());
  document.body.innerHTML = "";
  await render(inCategory("article", { completedAt: 1 }));
  expect(doneButton()?.textContent).toBe("Done");
  const captions = Array.from(
    document.querySelectorAll("button span[aria-hidden='true']")
  ).map((caption) => caption.textContent);
  expect(captions).not.toContain("Read");
});

test("clicking it runs the card's done action", async () => {
  const runAction = mock(async (_action: string) => true);
  await render(inCategory("movie"), runAction);
  await act(() => doneButton()?.click());
  expect(runAction.mock.calls).toEqual([["done"]]);
});

test.each([
  ["a note", card({ type: "text", url: undefined })],
  ["a link in Trash", inCategory("movie", { isDeleted: true })],
])("%s has no done button", async (_name, shown) => {
  await render(shown);
  expect(doneButton()).toBeUndefined();
});
