import { Effect } from "effect";
import type { SearchUrlState } from "@/lib/searchUrlState";

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { makeLibraryPage } = await import("@/lib/libraryPage");
const { EMPTY_SEARCH_URL_STATE } = await import("@/lib/searchUrlState");
const { LibraryHeader } = await import("../LibraryHeader");

/** Lets lazy code and effects run until `check` holds, however busy the machine is. */
export const until = Effect.fnUntraced(function* (check: () => boolean) {
  for (let tries = 0; tries < 400 && !check(); tries += 1) {
    yield* act(() => Effect.sleep(5));
  }
});

/** A library page's header over its real page, whose URL is `url()`. */
export const openHeader = Effect.fnUntraced(function* (
  first: Partial<SearchUrlState> = {}
) {
  const transport = yield* Effect.promise(() => createAppTransport());
  transport.onCall(() => Effect.succeed({ outcome: "skipped" }));
  transport.seed("listFolders", { items: [] });
  transport.seed("listLibraryCards", {
    items: [],
    pageInfo: { hasMore: false, nextCursor: null },
  });
  transport.seed("getTagSummary", {
    summary: { items: [{ count: 3, name: "design" }] },
  });
  let input = {
    selectedCardId: null,
    url: { ...EMPTY_SEARCH_URL_STATE, ...first },
    view: "all" as const,
  };
  const page = makeLibraryPage(transport.client, input, () => ({
    navigateView: () => undefined,
    readUrl: () => input.url,
    switchCard: () => undefined,
    writeUrl: (update) => {
      input = { ...input, url: update(input.url) };
      page.update(input);
    },
  }));
  const doors = {
    editFolder: () => undefined,
    pickNew: () => undefined,
    saveSearch: () => undefined,
  };
  const header = () =>
    draw(
      LibraryHeader,
      transport.client.registry.get(page.viewAtom).header,
      (event) => page.onHeader(event, doors)
    );
  const container = document.body.appendChild(document.createElement("div"));
  const root = openPage(container, transport.client);
  const stop = transport.client.registry.subscribe(page.viewAtom, () =>
    root.show(header())
  );
  yield* act(() => root.show(header()));
  yield* act(() => transport.settle());
  return {
    close: Effect.fnUntraced(function* () {
      page.search.stop();
      stop();
      yield* act(() => root.close());
      container.remove();
    }),
    container,
    search: () =>
      transport.client.registry.get(page.viewAtom).search.searchState,
    settle: () => act(() => transport.settle()),
    transport,
    url: () => input.url,
  };
});
