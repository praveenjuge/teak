import { expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import {
  APP_PAGES_CACHE,
  APP_PAGES_MAX_AGE_MS,
  FORGET_PAGES_MESSAGE,
  FRESH_PAGE_HEADER,
  KEEP_PAGE_MESSAGE,
  PAGE_GONE_STATUS,
  TOKEN_SCRIPT,
} from "../appPages";
import { shareWorkerSource } from "../shareWorker";

const ORIGIN = "https://teak.test";
const JS = "/app/assets/index-A1.js";
const SECRET = "secret-token";

const html = (cards: string, more = "") =>
  `<html><script src="${JS}"></script>["listLibraryCards"]${cards}${more}${TOKEN_SCRIPT}"${SECRET}"</script></body></html>`;

/** A response as a service worker's own fetch sees it. */
const typed = (response: Response, type: string): Response => {
  const { clone } = response;
  Object.defineProperty(response, "type", { value: type });
  Object.defineProperty(response, "clone", {
    value: () => typed(clone.call(response), type),
  });
  return response;
};
const redirect = () => typed(new Response(null), "opaqueredirect");

const makeWorker = () => {
  const listeners = new Map<string, (event: object) => void>();
  const stores = new Map<string, Map<string, Response>>();
  let writing = Promise.resolve();
  const href = (request: Request | string) =>
    new URL(typeof request === "string" ? request : request.url, ORIGIN).href;
  const caches = {
    delete: (name: string) => Promise.resolve(stores.delete(name)),
    open: (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return Promise.resolve({
        delete: (key: Request | string) =>
          Promise.resolve(store.delete(href(key))),
        keys: () =>
          Promise.resolve([...store.keys()].map((url) => new Request(url))),
        match: (key: Request | string) =>
          Promise.resolve(store.get(href(key))?.clone()),
        // As browsers do: the old copy goes before the new one is written.
        put: (key: Request | string, response: Response) => {
          store.delete(href(key));
          return writing.then(() => {
            store.set(href(key), response);
          });
        },
      });
    },
  };
  let pageOf: (path: string) => Response = () => new Response(html("one"));
  let clock = 1_000_000;
  let online = true;
  const network = (input: Request | string) => {
    if (!online) {
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    const { pathname } = new URL(href(input));
    return Promise.resolve(
      pathname.startsWith("/app/assets/")
        ? typed(new Response("code"), "basic")
        : pageOf(pathname)
    );
  };
  new Function("self", "caches", "fetch", "Date", shareWorkerSource)(
    {
      addEventListener: (type: string, listener: (event: object) => void) =>
        listeners.set(type, listener),
      clients: { claim: () => Promise.resolve() },
      location: { origin: ORIGIN },
      skipWaiting: () => undefined,
    },
    caches,
    network,
    { now: () => clock }
  );
  /** Sends an event, and waits for its answer and all it leaves running. */
  const send = Effect.fnUntraced(function* (type: string, event: object) {
    const work: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    listeners.get(type)?.({
      ...event,
      respondWith: (value: Promise<Response>) => {
        answer = value;
      },
      waitUntil: (value: Promise<unknown>) => {
        work.push(value);
      },
    });
    const response = yield* Effect.promise(() => Promise.resolve(answer));
    const text = response && (yield* Effect.promise(() => response.text()));
    for (const done of work) {
      yield* Effect.promise(() => done);
    }
    return { status: response?.status, text };
  });
  const request = (path: string, more: object = {}) => ({
    cache: "default",
    headers: new Headers(),
    method: "GET",
    mode: "navigate",
    url: `${ORIGIN}${path}`,
    ...more,
  });
  return {
    pass: (millis: number) => {
      clock += millis;
    },
    cutNetwork: () => {
      online = false;
    },
    /** Holds every write to the caches until the function it gives runs. */
    holdWrites: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      writing = promise;
      return resolve;
    },
    stores,
    post: (data: object) => send("message", { data }),
    serve: (page: typeof pageOf) => {
      pageOf = page;
    },
    visit: (path = "/app/", more: object = {}) =>
      send("fetch", { request: request(path, more), resultingClientId: "tab" }),
    fresh: (path = "/app/") =>
      send("fetch", {
        clientId: "tab",
        request: request(path, {
          headers: new Headers({ [FRESH_PAGE_HEADER]: "1" }),
          mode: "cors",
        }),
      }),
  };
};

it.live(
  "shows a kept page, without its token, and hands over the new one",
  () =>
    Effect.gen(function* () {
      const worker = makeWorker();
      expect((yield* worker.visit()).text).toContain(SECRET);
      worker.serve(() => new Response(html("two")));

      const { text } = yield* worker.visit("/app");
      expect(text).toContain("one");
      expect(text).not.toContain(SECRET);
      const fresh = yield* worker.fresh();
      expect(fresh.text).toContain("two");
      expect(fresh.text).toContain(SECRET);
      // The new one is what the next visit shows.
      expect((yield* worker.visit()).text).toContain("two");
    })
);

it.live("opens from the browser while the kept page is being replaced", () =>
  Effect.gen(function* () {
    const worker = makeWorker();
    yield* worker.visit();
    worker.serve(() => new Response(html("two")));
    const write = worker.holdWrites();
    const keeping = yield* Effect.forkChild(
      worker.post({ path: "/app/", type: KEEP_PAGE_MESSAGE })
    );
    yield* Effect.sleep("20 millis");
    const visit = yield* Effect.forkChild(worker.visit());
    yield* Effect.sleep("20 millis");
    write();
    yield* Fiber.join(keeping);
    const { text } = yield* Fiber.join(visit);
    expect(text).toContain("two");
    expect(text).not.toContain(SECRET);
  })
);

it.live("asks the server for a reload, an old page and a missing file", () =>
  Effect.gen(function* () {
    const worker = makeWorker();
    yield* worker.visit();
    worker.serve(() => new Response(html("two")));
    expect(
      (yield* worker.visit("/app/", { cache: "no-cache" })).text
    ).toContain("two");

    worker.serve(() => new Response(html("three")));
    worker.pass(APP_PAGES_MAX_AGE_MS);
    expect((yield* worker.visit()).text).toContain("three");

    worker.serve(() => new Response(html("four")));
    worker.stores.get("teak-app-assets-v1")?.clear();
    expect((yield* worker.visit()).text).toContain("four");
  })
);

it.live("keeps opening the page with no network, reloads too", () =>
  Effect.gen(function* () {
    const worker = makeWorker();
    yield* worker.visit();
    worker.cutNetwork();
    expect((yield* worker.visit()).text).toContain("one");
    expect(
      (yield* worker.visit("/app/", { cache: "no-cache" })).text
    ).toContain("one");
    expect((yield* worker.visit()).text).toContain("one");
    // The files it needs come from the browser as well.
    expect((yield* worker.visit(JS, { mode: "no-cors" })).text).toBe("code");
  })
);

it.live("keeps only whole library pages", () =>
  Effect.gen(function* () {
    const worker = makeWorker();
    const kept = () => [...(worker.stores.get(APP_PAGES_CACHE)?.keys() ?? [])];
    worker.serve((path) =>
      path === "/app/f/cut"
        ? new Response(html("one").slice(0, -7))
        : new Response(
            html("one", path === "/app/f/waits" ? '"pending":true' : "")
          )
    );
    for (const path of [
      "/app/settings",
      "/app/?q=words",
      "/app/f/cut",
      "/app/f/waits",
      "/app/f/whole",
    ]) {
      yield* worker.visit(path);
    }
    expect(kept()).toEqual([`${ORIGIN}/app/f/whole`]);
  })
);

it.live("deletes them all once the session is over", () =>
  Effect.gen(function* () {
    const worker = makeWorker();
    const kept = () => worker.stores.has(APP_PAGES_CACHE);
    yield* worker.visit();
    worker.serve(redirect);
    yield* worker.visit();
    expect((yield* worker.fresh()).status).toBe(PAGE_GONE_STATUS);
    expect(kept()).toBe(false);

    for (const leave of [
      () => worker.post({ type: FORGET_PAGES_MESSAGE }),
      () => worker.visit("/app/sign-in"),
      () => worker.visit("/app/callback"),
    ]) {
      worker.serve(() => new Response(html("one")));
      yield* worker.visit();
      expect(kept()).toBe(true);
      yield* leave();
      expect(kept()).toBe(false);
    }
  })
);

it.live("keeps a page again when the app says it changed", () =>
  Effect.gen(function* () {
    const worker = makeWorker();
    yield* worker.visit();
    worker.serve(() => new Response(html("two")));
    yield* worker.post({ path: "/app/", type: KEEP_PAGE_MESSAGE });
    expect((yield* worker.visit()).text).toContain("two");
  })
);
