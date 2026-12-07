import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import type { ClientCard } from "@/lib/cardTypes";
import type { SearchUrlState } from "@/lib/searchUrlState";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act, useCallback, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCardsSearchController } = await import(
  "../useCardsSearchController"
);
const { useSearchResults } = await import("../useSearchResults");
const { EMPTY_SEARCH_URL_STATE } = await import("@/lib/searchUrlState");

type Controller = ReturnType<typeof useCardsSearchController>;

let root: Root | undefined;
let controller: Controller;
let shown: ClientCard[] = [];
// The page's URL: the search it holds, and the server's answer for it, or
// the last answer while it loads.
let url: SearchUrlState = EMPTY_SEARCH_URL_STATE;
let moveUrl: (next: SearchUrlState) => void = () => undefined;
let answer: { cards: ClientCard[]; for: string | undefined } = {
  cards: [],
  for: undefined,
};

function Harness() {
  const [urlState, setUrlState] = useState(url);
  const onUrlStateChange = useCallback(
    (update: (current: SearchUrlState) => SearchUrlState) => {
      url = update(url);
      setUrlState(url);
    },
    []
  );
  moveUrl = (next) => {
    url = next;
    setUrlState(next);
  };
  controller = useCardsSearchController({
    onUrlStateChange,
    readUrlState: () => url,
    urlState,
  });
  shown = useSearchResults(controller, answer.cards, {
    isPlaceholderData: answer.for !== controller.queryArgs.searchQuery,
  }).displayCards;
  return null;
}

const card = (id: string, content: string): ClientCard =>
  ({
    aiTags: [],
    content,
    createdAt: 1,
    id,
    isArchived: false,
    isFavorited: false,
    tags: [],
    type: "text",
    updatedAt: 1,
    userId: "user-1",
  }) as unknown as ClientCard;

const render = () => act(() => root?.render(<Harness />));
const answerWith = async (cards: ClientCard[]) => {
  answer = { cards, for: controller.queryArgs.searchQuery };
  await render();
};
const displayedIds = () => shown.map((c) => c.id);

beforeEach(async () => {
  jest.useFakeTimers();
  url = EMPTY_SEARCH_URL_STATE;
  answer = { cards: [], for: undefined };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await render();
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  jest.useRealTimers();
});

test("waits for typing to pause before the URL and the results take the words", async () => {
  for (const value of ["d", "de", "des"]) {
    await act(() => controller.searchBarProps.onSearchChange(value));
    await act(() => jest.advanceTimersByTime(100));
  }
  expect(url.q).toBe("");
  expect(controller.queryArgs.searchQuery).toBeUndefined();
  expect(controller.isSearchPending).toBe(true);

  await act(() => jest.advanceTimersByTime(99));
  expect(controller.queryArgs.searchQuery).toBeUndefined();

  await act(() => jest.advanceTimersByTime(1));
  expect(url.q).toBe("des");
  expect(controller.queryArgs.searchQuery).toBe("des");
  expect(controller.isSearchPending).toBe(false);
});

test("clears the search at once when the box is emptied", async () => {
  await act(() => controller.searchBarProps.onSearchChange("design"));
  await act(() => jest.advanceTimersByTime(200));
  expect(controller.queryArgs.searchQuery).toBe("design");

  await act(() => controller.searchBarProps.onSearchChange(""));
  expect(url.q).toBe("");
  expect(controller.queryArgs.searchQuery).toBeUndefined();
});

test("narrows the cards shown at once while typing pauses", async () => {
  await answerWith([card("a", "design"), card("b", "other")]);
  await act(() => controller.searchBarProps.onSearchChange("desi"));
  expect(displayedIds()).toEqual(["a"]);
});

test("a URL moved by Back shows its search in the box as chips", async () => {
  await act(() => controller.searchBarProps.onSearchChange("design"));
  await act(() => jest.advanceTimersByTime(200));
  await act(() =>
    moveUrl({ ...EMPTY_SEARCH_URL_STATE, q: "kestrel tag:birds" })
  );
  expect(controller.searchQuery).toBe("");
  expect(controller.keywordTags).toEqual(["kestrel"]);
  expect(controller.qualifierChips).toEqual(["tag:birds"]);
});

test("a picked type is a filter in the URL, and a typed type: becomes one", async () => {
  await act(() => controller.addFilter("image"));
  expect(url.types).toEqual(["image"]);
  await act(() => controller.searchBarProps.onSearchChange("type:link"));
  await act(() => jest.advanceTimersByTime(200));
  expect(url.q).toBe("");
  expect(url.types.sort()).toEqual(["image", "link"]);
});

test("keeps a card the server found by text inside its file, but narrows the last answer", async () => {
  const pdf = { ...card("pdf", "supplier-review.pdf"), hasFileText: true };
  await act(() => controller.searchBarProps.onSearchChange("kestrel"));
  await act(() => jest.advanceTimersByTime(200));
  await answerWith([pdf]);
  expect(displayedIds()).toEqual(["pdf"]);

  await act(() => controller.searchBarProps.onSearchChange("kestrel invoice"));
  expect(displayedIds()).toEqual([]);
});

test("hides a card the server ranked for only some of the words", async () => {
  const note = card("note", "matrix-17");
  await act(() =>
    controller.searchBarProps.onSearchChange("matrix-17-missing")
  );
  await act(() => jest.advanceTimersByTime(200));
  await answerWith([note]);
  expect(displayedIds()).toEqual([]);
});
