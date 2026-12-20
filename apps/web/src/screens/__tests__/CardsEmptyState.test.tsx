import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { CardsEmptyState } = await import("../CardsEmptyState");

let root: Root | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});
afterAll(() => GlobalRegistrator.unregister());

type Props = ComponentProps<typeof CardsEmptyState>;
const noop = () => undefined;
const render = (props: Partial<Props>) => (
  <CardsEmptyState
    folder={undefined}
    hasNoFilters={false}
    hasNoSearchFilters
    isFolderView={false}
    isLoading={false}
    listsTodo={false}
    noResults={{ chips: [], hasFilters: false, query: "", onClearAll: noop }}
    onAddCardsToFolder={noop}
    onEditSmartFolder={noop}
    onGoToEverything={noop}
    onOpenCard={noop}
    showArchivedOnly={false}
    similar={null}
    vaultLoading={false}
    viewHasHiddenCards={false}
    {...props}
  />
);

async function hydrate(props: Partial<Props>) {
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(render(props));
  await act(() => {
    root = hydrateRoot(container, render(props));
  });
  return container;
}

test("a deleted folder replaces the manual folder action and clears the hidden hint", async () => {
  const add = mock(noop);
  const leave = mock(noop);
  const props = {
    isFolderView: true,
    onAddCardsToFolder: add,
    onGoToEverything: leave,
    viewHasHiddenCards: true,
  };
  const container = await hydrate({
    ...props,
    folder: {
      id: "folder_1",
      kind: "manual",
      name: "Reading",
      cardCount: 0,
      createdAt: 1,
      updatedAt: 1,
      color: null,
      rules: null,
      ruleRunId: null,
      query: null,
    },
  });
  expect(container.textContent).toContain("Some cards are hidden");
  await act(() => container.querySelector("button")?.click());
  expect(add).toHaveBeenCalledWith("folder_1");
  await act(() =>
    root?.render(render({ ...props, folder: null, isLoading: true }))
  );
  expect(container.textContent).not.toContain("Some cards are hidden");
  expect(container.textContent).toContain("Go to Everything");
  await act(() => container.querySelector("button")?.click());
  expect(leave).toHaveBeenCalledTimes(1);
  expect(add).toHaveBeenCalledTimes(1);
});

test("search retry is available on failure and disappears at the rate limit", async () => {
  const retry = mock(noop);
  const similar = { retry, anchorPending: false, like: true };
  const container = await hydrate({
    similar: { ...similar, outcome: "unavailable" },
  });
  await act(() => container.querySelector("button")?.click());
  expect(retry).toHaveBeenCalledTimes(1);
  await act(() =>
    root?.render(render({ similar: { ...similar, outcome: "rate_limited" } }))
  );
  expect(container.textContent).toContain("Too many searches");
  expect(container.querySelector("button")).toBeNull();
});
