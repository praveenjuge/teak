import type { SearchUrlState } from "@/lib/searchUrlState";

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { makeLibraryPage } = await import("@/lib/libraryPage");
const { EMPTY_SEARCH_URL_STATE } = await import("@/lib/searchUrlState");
const { LibraryHeader } = await import("../LibraryHeader");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { flushSync } = await import("react-dom");
const { useAtomValue } = await import("@effect/atom-react");

/** Lets lazy code and effects run until `check` holds, however busy the machine is. */
export const until = async (check: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 400 && !check(); tries += 1) {
    await act(() => Bun.sleep(5));
  }
};

/** A library page's header over its real page, whose URL is `url()`. */
export const openHeader = async (first: Partial<SearchUrlState> = {}) => {
  const transport = await createAppTransport();
  transport.onCall(() => Promise.resolve({ outcome: "skipped" }));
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
  const Header = () => (
    <EffectView
      component={LibraryHeader}
      onEmit={(event) => flushSync(() => page.onHeader(event, doors))}
      props={useAtomValue(page.viewAtom).header}
    />
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(() =>
    root.render(
      <transport.Provider>
        <Header />
      </transport.Provider>
    )
  );
  await act(() => transport.settle());
  return {
    close: async () => {
      page.search.stop();
      await act(() => root.unmount());
      container.remove();
    },
    container,
    search: () =>
      transport.client.registry.get(page.viewAtom).search.searchState,
    settle: () => act(() => transport.settle()),
    transport,
    url: () => input.url,
  };
};
