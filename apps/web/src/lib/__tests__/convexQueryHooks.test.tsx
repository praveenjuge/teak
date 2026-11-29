import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });

const { api } = await import("@teak/convex");
const { act, Suspense, use, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { ConvexProvider } = await import("convex/react");
const { ConvexQueryCacheProvider } = await import(
  "convex-helpers/react/cache/provider"
);
const { QuerySeedsProvider, usePaginatedQuery, useQuery } = await import(
  "../convexQueryHooks"
);
const { createConvexTransport } = await import(
  "../../components/settings/__tests__/helpers/convexTransport"
);

type Seeds = Parameters<typeof QuerySeedsProvider>[0]["seeds"];

const folderId = "folder_1" as never;
const folder = { _id: "folder_1", name: "Reading" };
const firstPage = {
  page: [{ _id: "card_1" }, { _id: "card_2" }],
  isDone: false,
  continueCursor: "next",
};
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
let container: HTMLDivElement;
let transport: ReturnType<typeof createConvexTransport>;
let seen: unknown[] = [];

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  seen = [];
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function Folder({ skip = false }: { skip?: boolean }) {
  const value = useQuery(api.folders.getFolder, skip ? "skip" : { folderId });
  seen.push(value);
  return <p>{value ? (value as { name: string }).name : "loading"}</p>;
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
  <ConvexProvider client={transport.client}>
    <QuerySeedsProvider seeds={seeds}>
      <ConvexQueryCacheProvider>{children}</ConvexQueryCacheProvider>
    </QuerySeedsProvider>
  </ConvexProvider>
);

async function mount(seeds: Seeds, children: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() => root?.render(tree(seeds, children)));
}

const text = () => container.textContent ?? "";
const folderSeed = {
  name: "folders:getFolder",
  args: { folderId: "folder_1" },
  value: folder,
};

test("renders the seed on the server", () => {
  transport = createConvexTransport();
  expect(renderToString(tree([folderSeed], <Folder />))).toContain("Reading");
});

test("deferred seeds show the loading frame until the page load's promise resolves", async () => {
  transport = createConvexTransport();
  let resolveSeeds: (seeds: (typeof folderSeed)[]) => void = () => undefined;
  const pending = new Promise<(typeof folderSeed)[]>((resolve) => {
    resolveSeeds = resolve;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <Suspense fallback={<p>loading frame</p>}>
        {tree(pending, <Folder />)}
      </Suspense>
    )
  );
  expect(text()).toBe("loading frame");

  await act(async () => {
    resolveSeeds([folderSeed]);
    await pending;
  });
  expect(text()).toBe("Reading");
});

// CardsScreen keeps its own copy of the cards and updates it during render
// whenever `results` changes; a new empty array on every render looped.
function SyncedCards() {
  const { results, status } = usePaginatedQuery(
    api.cards.searchCardsPaginated,
    { favoritesOnly: true, searchQuery: "lily" },
    { initialNumItems: 30 }
  );
  const [synced, setSynced] = useState<typeof results | null>(null);
  if (synced !== results) {
    setSynced(results);
  }
  return <p>{status}</p>;
}

test("renders an unseeded page query on the server as loading, with steady results", () => {
  transport = createConvexTransport();
  expect(renderToString(tree([], <SyncedCards />))).toContain(
    "LoadingFirstPage"
  );
});

test("shows the seed while the live query loads, then the live result", async () => {
  transport = createConvexTransport();
  await mount([folderSeed], <Folder />);
  expect(text()).toBe("Reading");

  await act(() =>
    transport.reply("folders:getFolder", { ...folder, name: "Live" })
  );
  expect(text()).toBe("Live");
});

test("never falls back to a seed once the live result arrived", async () => {
  transport = createConvexTransport();
  await mount([folderSeed], <Folder />);
  await act(() =>
    transport.reply("folders:getFolder", { ...folder, name: "Live" })
  );

  // The subscription starts over (a new owner's cache, a dropped query).
  await act(() => transport.reply("folders:getFolder", undefined));
  expect(text()).toBe("loading");
});

test("ignores a seed for skipped queries and for other arguments", async () => {
  transport = createConvexTransport();
  await mount(
    [{ ...folderSeed, args: { folderId: "folder_2" } }],
    <>
      <Folder />
      <Folder skip />
    </>
  );
  expect(text()).toBe("loadingloading");
  expect(seen.every((value) => value === undefined)).toBe(true);
});

test("shows a seeded first page as still loading more, then the live pages", async () => {
  transport = createConvexTransport();
  await mount([cardsSeed(firstPage)], <Cards />);
  expect(text()).toBe("LoadingMore:card_1,card_2");

  await act(() =>
    transport.reply("cards:searchCardsPaginated", {
      ...firstPage,
      page: [{ _id: "card_3" }],
    })
  );
  expect(text()).toBe("CanLoadMore:card_3");

  await act(() => transport.reply("cards:searchCardsPaginated", undefined));
  expect(text()).toBe("LoadingFirstPage:");
});

test("shows a complete seeded first page as exhausted", async () => {
  transport = createConvexTransport();
  await mount([cardsSeed({ ...firstPage, isDone: true })], <Cards />);
  expect(text()).toBe("Exhausted:card_1,card_2");
});

// The server has no live results: render its HTML on a transport of its own.
async function hydrate(
  seeds: Seeds,
  children: React.ReactNode,
  beforeHydrate: () => void = () => undefined
) {
  const { hydrateRoot } = await import("react-dom/client");
  const errors: unknown[] = [];
  const browser = transport;
  transport = createConvexTransport();
  container = document.createElement("div");
  document.body.append(container);
  const html = renderToString(tree(seeds, children));
  // happy-dom's DOMParser drops comments, and with them Suspense's markers.
  container.append(document.createRange().createContextualFragment(html));
  transport = browser;
  const serverHtml = text();
  beforeHydrate();
  await act(() => {
    root = hydrateRoot(container, tree(seeds, children), {
      onRecoverableError: (error) => errors.push(error),
    });
  });
  return { errors, serverHtml };
}

test("hydrates the seed even when the live result is already in, then shows it", async () => {
  transport = createConvexTransport();
  transport.seed("folders:getFolder", { ...folder, name: "Live" });
  transport.seed("cards:searchCardsPaginated", {
    ...firstPage,
    page: [{ _id: "card_3" }],
  });
  const { errors, serverHtml } = await hydrate(
    [folderSeed, cardsSeed(firstPage)],
    <>
      <Folder />
      <Cards />
    </>
  );
  expect(serverHtml).toBe("ReadingLoadingMore:card_1,card_2");
  expect(errors).toEqual([]);
  expect(text()).toBe("LiveCanLoadMore:card_3");
});

test("hydrates an unseeded query as loading even when the live result is already in", async () => {
  transport = createConvexTransport();
  transport.seed("folders:getFolder", { ...folder, name: "Live" });
  transport.seed("cards:searchCardsPaginated", firstPage);
  const { errors, serverHtml } = await hydrate(
    [],
    <>
      <Folder />
      <Cards />
    </>
  );
  expect(serverHtml).toBe("loadingLoadingFirstPage:");
  expect(errors).toEqual([]);
  expect(text()).toBe("LiveCanLoadMore:card_1,card_2");
});

test("a reader that hydrates later still gets the seed another reader retired", async () => {
  transport = createConvexTransport();
  transport.seed("folders:getFolder", { ...folder, name: "Live" });
  let gate: Promise<void> | null = null;
  let open: () => void = () => undefined;
  function Later() {
    if (gate) {
      use(gate);
    }
    return <Folder />;
  }
  const page = (
    <>
      <Folder />
      <Suspense fallback={<p>waiting</p>}>
        <Later />
      </Suspense>
    </>
  );
  const pending = new Promise<void>((resolve) => {
    open = resolve;
  });
  const { errors, serverHtml } = await hydrate([folderSeed], page, () => {
    gate = pending;
  });
  expect(serverHtml).toBe("ReadingReading");

  await act(async () => {
    open();
    await pending;
  });
  expect(errors).toEqual([]);
  expect(text()).toBe("LiveLive");
});
