import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });

const { api } = await import("@teak/convex");
const { act } = await import("react");
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { renderToString: renderHtml } = await import("react-dom/server");
// React separates adjacent text with comments; the tests read the text.
const renderToString = (node: React.ReactNode) =>
  renderHtml(node).replaceAll("<!-- -->", "");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const {
  holdsWorkInProgress,
  QuerySeedsProvider,
  useMutation,
  usePaginatedQuery,
  useQuery,
} = await import("@/lib/queryHooks");
const { appQueryKey, beginWrite, endWrite, readAppFunction, StaleReadError } =
  await import("@/lib/appQueryClient");

type Seeds = Parameters<typeof QuerySeedsProvider>[0]["seeds"];

const folderId = "folder_1" as never;
const folderSeed = (value: unknown) => ({
  name: "folders:getFolder",
  args: { folderId: "folder_1" },
  value: value as never,
});
const cardsSeed = (value: unknown) => ({
  name: "cards:searchCardsPaginated",
  // Built in another key order than the hook's args, as the server does.
  args: {
    paginationOpts: { numItems: 30, id: 0, cursor: null },
    favoritesOnly: true,
  },
  value: value as never,
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  transport.client.clear();
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function Folder({ skip = false }: { skip?: boolean }) {
  const value = useQuery(api.folders.getFolder, skip ? "skip" : { folderId });
  if (value === undefined) {
    return <p>loading</p>;
  }
  return <p>{value === null ? "none" : (value as { name: string }).name}</p>;
}

function Cards() {
  const { results, status } = usePaginatedQuery(
    api.cards.searchCardsPaginated,
    { favoritesOnly: true },
    { initialNumItems: 30 }
  );
  return (
    <p>
      {status}:{results.map((card) => card._id).join(",")}
    </p>
  );
}

const tree = (seeds: Seeds, children: React.ReactNode) => (
  <transport.Provider>
    <QuerySeedsProvider seeds={seeds}>{children}</QuerySeedsProvider>
  </transport.Provider>
);

async function mount(seeds: Seeds, children: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() => root?.render(tree(seeds, children)));
  return container;
}

describe("seeds", () => {
  test("render on the server, and an unseeded query renders loading", () => {
    const html = renderToString(
      tree(
        [folderSeed({ name: "Reading" })],
        <>
          <Folder />
          <Cards />
        </>
      )
    );
    expect(html).toContain("Reading");
    expect(html).toContain("LoadingFirstPage:");
  });

  test("hydrate to exactly the server's page, then show the live answer", async () => {
    const seeds = [folderSeed({ name: "Reading" })];
    container = document.createElement("div");
    container.innerHTML = renderToString(tree(seeds, <Folder />));
    document.body.append(container);
    transport.seed("folders:getFolder", { name: "Reading, renamed" });
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await act(() => {
        root = hydrateRoot(
          container as HTMLDivElement,
          tree(seeds, <Folder />)
        );
      });
      await act(transport.settle);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
    expect(container.textContent).toBe("Reading, renamed");
  });

  test("a null answer is shown, never the seed again", async () => {
    transport.seed("folders:getFolder", null);
    const shown = await mount([folderSeed({ name: "Reading" })], <Folder />);
    await act(transport.settle);
    expect(shown.textContent).toBe("none");
  });

  test("a skipped query ignores its seed", async () => {
    const shown = await mount(
      [folderSeed({ name: "Reading" })],
      <Folder skip />
    );
    expect(shown.textContent).toBe("loading");
  });

  test("a seeded first page shows as loading more, or exhausted when done", () => {
    const more = renderToString(
      tree(
        [
          cardsSeed({
            page: [{ _id: "card_1" }],
            isDone: false,
            continueCursor: "next",
          }),
        ],
        <Cards />
      )
    );
    expect(more).toContain("LoadingMore:card_1");
    const done = renderToString(
      tree(
        [
          cardsSeed({
            page: [{ _id: "card_1" }],
            isDone: true,
            continueCursor: null,
          }),
        ],
        <Cards />
      )
    );
    expect(done).toContain("Exhausted:card_1");
  });
});

describe("pages", () => {
  test("load more pages after the first, and report when they end", async () => {
    let loadMore: ((items: number) => void) | undefined;
    function Paged() {
      const page = usePaginatedQuery(
        api.cards.searchCardsPaginated,
        { favoritesOnly: true },
        { initialNumItems: 2 }
      );
      loadMore = page.loadMore;
      return (
        <p>
          {page.status}:{page.results.map((card) => card._id).join(",")}
        </p>
      );
    }
    const shown = await mount([], <Paged />);
    await act(() =>
      transport.reply("cards:searchCardsPaginated", {
        page: [{ _id: "card_1" }, { _id: "card_2" }],
        isDone: false,
        continueCursor: "next",
      })
    );
    expect(shown.textContent).toBe("CanLoadMore:card_1,card_2");
    await act(() => loadMore?.(2));
    await act(() =>
      transport.reply(
        "cards:searchCardsPaginated",
        { page: [{ _id: "card_3" }], isDone: true, continueCursor: null },
        (args) =>
          (args.paginationOpts as { cursor: string | null }).cursor === "next"
      )
    );
    expect(shown.textContent).toBe("Exhausted:card_1,card_2,card_3");
  });
});

describe("writes", () => {
  function Rename({
    onReady,
  }: {
    onReady: (run: () => Promise<unknown>) => void;
  }) {
    const rename = useMutation(api.folders.updateFolder).withOptimisticUpdate(
      (store, args) => {
        store.setQuery(api.folders.getFolder, { folderId: args.folderId }, {
          name: String(args.name),
        } as never);
      }
    );
    onReady(() => rename({ folderId, name: "Renamed" } as never));
    return <Folder />;
  }

  test("show the optimistic value at once, then read the query again", async () => {
    transport.seed("folders:getFolder", { name: "Reading" });
    let run: (() => Promise<unknown>) | undefined;
    const shown = await mount(
      [],
      <Rename
        onReady={(next) => {
          run = next;
        }}
      />
    );
    await act(transport.settle);
    expect(shown.textContent).toBe("Reading");

    let finish: (value: unknown) => void = () => undefined;
    transport.onCall(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const reads = transport.requests.length;
    let written: Promise<unknown> | undefined;
    await act(async () => {
      written = run?.();
      await transport.settle();
    });
    expect(shown.textContent).toBe("Renamed");

    transport.seed("folders:getFolder", { name: "Renamed" });
    await act(async () => {
      finish(null);
      await written;
      await transport.settle();
    });
    expect(shown.textContent).toBe("Renamed");
    expect(transport.requests.length).toBeGreaterThan(reads);
  });

  test("put the old value back when the write fails", async () => {
    transport.seed("folders:getFolder", { name: "Reading" });
    let run: (() => Promise<unknown>) | undefined;
    const shown = await mount(
      [],
      <Rename
        onReady={(next) => {
          run = next;
        }}
      />
    );
    await act(transport.settle);
    transport.onCall(() => Promise.reject(new Error("Write failed")));

    await act(async () => {
      await run?.().catch(() => undefined);
      await transport.settle();
    });
    expect(shown.textContent).toBe("Reading");
  });

  test("a read that a write overtook never replaces what is cached", async () => {
    const key = appQueryKey("folders:getFolder", { folderId: "folder_1" });
    transport.client.setQueryData(key, { name: "Optimistic" });
    transport.seed("folders:getFolder", { name: "Before the write" });
    const read = readAppFunction(transport.client, key, "folders:getFolder", {
      folderId: "folder_1",
    });
    endWrite(beginWrite());
    await expect(read).rejects.toBeInstanceOf(StaleReadError);
  });

  test("a first answer that arrives during a write shows the write", async () => {
    const key = appQueryKey("folders:getFolder", { folderId: "folder_1" });
    transport.seed("folders:getFolder", { name: "Before the write" });
    const write = beginWrite((cache) =>
      cache.setQueryData(key, (folder: { name: string } | undefined) =>
        folder ? { ...folder, name: "Renamed" } : folder
      )
    );
    try {
      const read = await readAppFunction(
        transport.client,
        key,
        "folders:getFolder",
        { folderId: "folder_1" }
      );
      expect(read).toEqual({ name: "Renamed" });
    } finally {
      endWrite(write);
    }
  });
});

test("a query reads again while it shows a card being processed, a job running, or a summary on its way", () => {
  const processing = {
    _id: "card_1",
    processingStatus: { ai: { status: "pending" } },
  };
  const done = {
    _id: "card_2",
    processingStatus: { ai: { status: "completed" } },
  };
  const archiving = {
    _id: "card_3",
    processingStatus: { archive: { status: "pending" } },
  };
  expect(holdsWorkInProgress(processing)).toBe(true);
  expect(holdsWorkInProgress({ page: [done, processing] })).toBe(true);
  expect(
    holdsWorkInProgress({ pages: [{ page: [done] }, { page: [processing] }] })
  ).toBe(true);
  expect(holdsWorkInProgress({ page: [done, archiving] })).toBe(false);
  expect(holdsWorkInProgress(null)).toBe(false);
  expect(holdsWorkInProgress({ _id: "op_1", status: "running" })).toBe(true);
  expect(holdsWorkInProgress({ _id: "import_1", status: "importing" })).toBe(
    true
  );
  expect(holdsWorkInProgress({ _id: "op_1", status: "completed" })).toBe(false);
  expect(holdsWorkInProgress({ items: [], isRefreshing: true })).toBe(true);
  expect(holdsWorkInProgress({ items: [], isRefreshing: false })).toBe(false);
});
