import { afterEach, expect, test } from "bun:test";
import type { Id } from "@teak/api/appApi/model";
import { it } from "@teak/effect-test";
import { Deferred, Effect, Fiber } from "effect";
import { workerTransport } from "@/__tests__/helpers/testDoubles";
import { setWorkerTransport } from "../appApi";
import { makeAppStore } from "../appQueryClient";
import { firstLoadQueries, readsPages } from "../firstLoadQueries";
import {
  FIRST_LOAD_BUDGET_MS,
  pageQueriesLoad,
  prefetchPageQueries,
  streamedPageLoad,
} from "../pageQueries";
import { accountQueries } from "../queries/account";
import { cardQueries } from "../queries/cards";
import { folderQueries } from "../queries/folders";
import { tagQueries } from "../queries/tags";

// No DOM here: the loader runs as it does in the Worker's server render.

const previousApiUrl = process.env.VITE_PUBLIC_API_URL;

afterEach(() => {
  setWorkerTransport(null);
  process.env.VITE_PUBLIC_API_URL = previousApiUrl;
});

it.live(
  "the library server fetches cards and profile without sidebar or setup reads",
  () =>
    Effect.gen(function* () {
      process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
      setWorkerTransport({
        token: () => Promise.resolve("session-token"),
        fetch: (request) => {
          const path = new URL(request.url).pathname;
          if (path.endsWith("/me")) {
            return Promise.resolve(
              Response.json({
                data: {
                  id: "user_1",
                  email: "user@example.org",
                  locale: "en",
                  setupStartedAt: null,
                },
              })
            );
          }
          if (path.endsWith("/vault-setup")) {
            return Promise.resolve(
              Response.json({ status: "ready", startedAt: null })
            );
          }
          return Promise.resolve(
            Response.json({
              items: [],
              pageInfo: { hasMore: false, nextCursor: null },
            })
          );
        },
      });
      const store = yield* makeAppStore();
      yield* pageQueriesLoad(store, { pathname: "/", searchStr: "" }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            expect(
              store.getQueryData(accountQueries.me().queryKey)
            ).toBeDefined();
            expect(
              store.getQueryState(folderQueries.list().queryKey)
            ).toBeUndefined();
            expect(
              store.getQueryState(cardQueries.vaultSetup().queryKey)
            ).toBeUndefined();
            expect(
              store.getQueriesData({
                queryKey: ["app", "listLibraryCards"],
              })[0]?.[1]
            ).toBeDefined();
          })
        )
      );
    })
);

it.live(
  "a read that answers after the server's budget never reaches the page's cache",
  () =>
    Effect.gen(function* () {
      const LATE_MS = FIRST_LOAD_BUDGET_MS + 100;
      process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
      setWorkerTransport(
        workerTransport(
          Effect.fnUntraced(function* (request) {
            const { pathname } = new URL(request.url);
            if (pathname.endsWith("/email-saving")) {
              yield* Effect.sleep(LATE_MS);
              return Response.json({
                data: { address: "late@in.example.org" },
              });
            }
            return Response.json({
              data: { id: "user_1" },
              items: [],
              pageInfo: { hasMore: false, nextCursor: null },
            });
          })
        )
      );
      const queryClient = yield* makeAppStore();

      yield* pageQueriesLoad(queryClient, {
        pathname: "/settings/integrations",
        searchStr: "",
      });
      yield* Effect.sleep(LATE_MS - FIRST_LOAD_BUDGET_MS + 100);

      // What answered in time is handed to the browser with the page…
      expect(
        queryClient.getQueryState(accountQueries.apiKeys().queryKey)?.status
      ).toBe("success");
      // …and what didn't stays unanswered, so the page the server rendered as
      // loading is what the browser hydrates, and the browser reads it itself.
      const late = queryClient.getQueryState(
        accountQueries.emailSaving().queryKey
      );
      expect(late?.status).toBe("pending");
      expect(late?.data).toBeUndefined();
    })
);

it.live(
  "Security's server render lists the devices, so rows below them don't move",
  () =>
    Effect.gen(function* () {
      process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
      const requests: string[] = [];
      setWorkerTransport({
        token: () => Promise.resolve("session-token"),
        fetch: (request) => {
          const { pathname } = new URL(request.url);
          requests.push(pathname);
          return Promise.resolve(
            pathname.endsWith("/sessions")
              ? Response.json({
                  items: [{ id: "session_1", current: true, signedInAt: 1 }],
                  pageInfo: { hasMore: false, nextCursor: null },
                })
              : Response.json({
                  data: { id: "user_1" },
                  items: [],
                  pageInfo: { hasMore: false, nextCursor: null },
                })
          );
        },
      });
      const store = yield* makeAppStore();

      yield* pageQueriesLoad(store, {
        pathname: "/settings/security",
        searchStr: "",
      });

      expect(
        store
          .getQueryData<{ pages: { items: { id: string }[] }[] }>(
            accountQueries.sessions().queryKey
          )
          ?.pages[0]?.items.map(({ id }) => id)
      ).toEqual(["session_1"]);

      requests.length = 0;
      yield* pageQueriesLoad(yield* makeAppStore(), {
        pathname: "/settings/appearance",
        searchStr: "",
      });
      expect(requests.filter((path) => path.endsWith("/sessions"))).toEqual([]);
    })
);

it.live(
  "a cold folder starts its grid while the folder metadata is pending",
  () =>
    Effect.gen(function* () {
      process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
      const requests: string[] = [];
      const grid = yield* Deferred.make<void>();
      setWorkerTransport(
        workerTransport(
          Effect.fnUntraced(function* (request) {
            const url = new URL(request.url);
            requests.push(url.pathname);
            if (url.pathname.endsWith("/folders/manual")) {
              yield* Deferred.await(grid);
              return Response.json({
                id: "manual",
                name: "Example",
                kind: "manual",
                query: null,
                cardCount: 0,
                color: null,
                rules: null,
                ruleRunId: null,
                createdAt: 1,
                updatedAt: 1,
              });
            }
            if (
              url.pathname.endsWith("/cards/library") &&
              url.searchParams.get("folder") === "manual"
            ) {
              yield* Deferred.succeed(grid, undefined);
            }
            if (url.pathname.endsWith("/me")) {
              return Response.json({
                data: {
                  id: "user_1",
                  email: "user@example.org",
                  locale: "en",
                  setupStartedAt: null,
                },
              });
            }
            return Response.json({
              items: [],
              pageInfo: { hasMore: false, nextCursor: null },
            });
          })
        )
      );
      const store = yield* makeAppStore();
      yield* pageQueriesLoad(store, { pathname: "/f/manual", searchStr: "" });
      expect(requests.some((path) => path.endsWith("/folders"))).toBe(false);
      expect(
        store.getQueryState(
          folderQueries.folder({ folderId: "manual" }).queryKey
        )?.status
      ).toBe("success");
      expect(
        store.getQueriesData({ queryKey: ["app", "listLibraryCards"] })[0]?.[1]
      ).toBeDefined();
    })
);

it.live(
  "opening a prefetched tag list reads once until it is invalidated",
  () => {
    process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
    let reads = 0;
    setWorkerTransport({
      token: () => Promise.resolve("session-token"),
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/tags/summary")) {
          reads++;
          return Promise.resolve(Response.json({ summary: null }));
        }
        if (path.endsWith("/me")) {
          return Promise.resolve(
            Response.json({
              data: {
                id: "user_1",
                email: "user@example.org",
                locale: "en",
                setupStartedAt: null,
              },
            })
          );
        }
        return Promise.resolve(Response.json({ items: [] }));
      },
    });
    return Effect.gen(function* () {
      const store = yield* makeAppStore();
      const tags = tagQueries.summary();
      yield* prefetchPageQueries(store, new URL("https://app.example/tags"));
      const stop = store.observe(store.entry(tags.queryKey, tags));
      yield* Effect.yieldNow;
      expect(reads).toBe(1);
      yield* store.invalidateQueries({ queryKey: tags.queryKey });
      expect(reads).toBe(2);
      stop();
    });
  }
);

test("a known smart folder preloads the grid under its current rule", () => {
  const queries = firstLoadQueries(new URL("https://app.example/f/mood"), {
    folders: [{ id: "mood", kind: "smart", query: "type:image" }],
  });
  expect(queries.find(readsPages)?.queryKey).toEqual(
    cardQueries.search({
      folderId: "mood" as Id<"folders">,
      folderQuery: "type:image",
    }).queryKey
  );
});

it.live(
  "a streamed library page waits only for the shell, then streams its cards",
  () =>
    Effect.gen(function* () {
      const CARDS_MS = FIRST_LOAD_BUDGET_MS + 200;
      process.env.VITE_PUBLIC_API_URL = "https://api.test.example/api";
      setWorkerTransport(
        workerTransport(
          Effect.fnUntraced(function* (request) {
            const { pathname } = new URL(request.url);
            if (pathname.endsWith("/me")) {
              return Response.json({
                data: {
                  id: "user_1",
                  email: "user@example.org",
                  locale: "en",
                  setupStartedAt: null,
                },
              });
            }
            if (pathname.endsWith("/cards/library")) {
              yield* Effect.sleep(CARDS_MS);
              return Response.json({
                items: [],
                pageInfo: { hasMore: false, nextCursor: null },
              });
            }
            return Response.json({
              items: [],
              pageInfo: { hasMore: false, nextCursor: null },
            });
          })
        )
      );
      const store = yield* makeAppStore();
      const started = Date.now();
      const load = yield* streamedPageLoad(store, {
        pathname: "/",
        searchStr: "",
      });
      // The shell's read answered; the cards, slower than the old budget, did
      // not hold the page up and were not given up on either.
      expect(Date.now() - started).toBeLessThan(FIRST_LOAD_BUDGET_MS);
      expect(store.getQueryData(accountQueries.me().queryKey)).toBeDefined();
      const screen = load.screen && (yield* Fiber.join(load.screen));
      const keys = (screen ?? []).map(({ queryKey }) => queryKey[1]);
      expect(keys).toContain("listLibraryCards");
      expect(keys).not.toContain("getMe");
    })
);

it.live(
  "a streamed page in the browser loads as before, with nothing to stream",
  () =>
    Effect.gen(function* () {
      const previousWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = {};
      setWorkerTransport(
        workerTransport(() =>
          Effect.succeed(
            Response.json({
              items: [],
              pageInfo: { hasMore: false, nextCursor: null },
            })
          )
        )
      );
      yield* Effect.gen(function* () {
        const load = yield* streamedPageLoad(yield* makeAppStore(), {
          pathname: "/",
          searchStr: "",
        });
        expect(load.screen).toBeUndefined();
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            (globalThis as { window?: unknown }).window = previousWindow;
          })
        )
      );
    })
);
