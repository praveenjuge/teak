import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { APP_ASSETS_LIMIT, APP_ASSETS_MESSAGE } from "../appAssets";
import { shareWorkerSource } from "../shareWorker";

type Listener = (event: Record<string, unknown>) => void;
const ORIGIN = "https://teak.test";

const startWorker = (stale = false, claimRefused = false) => {
  const listeners = new Map<string, Listener>();
  const caches = new Map<string, Map<string, Response>>();
  const written: string[] = [];
  const cacheOf = (name: string) => {
    const entries = caches.get(name) ?? new Map<string, Response>();
    caches.set(name, entries);
    const key = (request: Request | string) =>
      new URL(typeof request === "string" ? request : request.url, ORIGIN).href;
    return {
      keys: () =>
        Promise.resolve([...entries.keys()].map((url) => new Request(url))),
      match: (request: Request | string) =>
        Promise.resolve(entries.get(key(request))?.clone()),
      delete: (request: Request | string) =>
        Promise.resolve(entries.delete(key(request))),
      put: (request: Request | string, response: Response) => {
        written.push(new URL(key(request)).pathname);
        entries.set(key(request), response);
        return Promise.resolve();
      },
    };
  };
  const fetched: string[] = [];
  const network = (input: Request | string, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    fetched.push(new URL(url).pathname);
    if (stale && init?.cache !== "reload") {
      return Promise.resolve(new Response("Not found", { status: 404 }));
    }
    // A same-origin answer, as a service worker's fetch sees it (and its
    // clones, which keep the type).
    const basic = (): Response => {
      const response = new Response(`code of ${url}`, { status: 200 });
      Object.defineProperty(response, "type", { value: "basic" });
      Object.defineProperty(response, "clone", { value: basic });
      return response;
    };
    return Promise.resolve(basic());
  };
  let claims = 0;
  const scope = {
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, listener),
    clients: {
      claim: () => {
        claims += 1;
        return claimRefused
          ? Promise.reject(new Error("not active"))
          : Promise.resolve();
      },
    },
    location: { origin: ORIGIN },
    skipWaiting: () => undefined,
  };
  new Function("self", "caches", "fetch", shareWorkerSource)(
    scope,
    { open: (name: string) => Promise.resolve(cacheOf(name)) },
    network
  );
  const request = (path: string, method = "GET") => {
    let response: Promise<Response> | undefined;
    listeners.get("fetch")?.({
      request: new Request(`${ORIGIN}${path}`, { method }),
      respondWith: (value: Promise<Response>) => {
        response = value;
      },
    });
    return response;
  };
  const post = Effect.fnUntraced(function* (data: unknown) {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get("message")?.({
      data,
      waitUntil: (value: Promise<unknown>) => {
        done = value;
      },
    });
    yield* Effect.promise(() => done);
  });
  const kept = () =>
    [...(caches.get("teak-app-assets-v1")?.keys() ?? [])].map(
      (url) => new URL(url).pathname
    );
  return { claims: () => claims, fetched, kept, post, request, written };
};

const settle = () => Effect.sleep(1);

describe("the app's files in the service worker", () => {
  it.live("answer from its cache once they've been fetched", () =>
    Effect.gen(function* () {
      const worker = startWorker();
      const first = yield* Effect.promise(async () =>
        worker.request("/app/assets/index-A1.js")
      );
      expect(yield* Effect.promise(() => first?.text())).toBe(
        `code of ${ORIGIN}/app/assets/index-A1.js`
      );
      yield* settle();
      const again = yield* Effect.promise(async () =>
        worker.request("/app/assets/index-A1.js")
      );
      expect(yield* Effect.promise(() => again?.text())).toBe(
        `code of ${ORIGIN}/app/assets/index-A1.js`
      );
      expect(worker.fetched).toEqual(["/app/assets/index-A1.js"]);
    })
  );

  it.live(
    "are written once, though a page and the worker both fetch them",
    () =>
      Effect.gen(function* () {
        const worker = startWorker();
        const path = "/app/assets/index-A1.js";
        const asked = worker.request(path);
        yield* worker.post({ type: APP_ASSETS_MESSAGE, urls: [path] });
        yield* Effect.promise(() => Promise.resolve(asked));
        yield* settle();
        expect(worker.fetched).toEqual([path, path]);
        expect(worker.written).toEqual([path]);
      })
  );

  it.live(
    "a cached 404 is revalidated once and the recovered file is kept",
    () =>
      Effect.gen(function* () {
        const worker = startWorker(true);
        const path = "/app/assets/lazy-A.js";
        expect(
          (yield* Effect.promise(async () => worker.request(path)))?.status
        ).toBe(200);
        yield* settle();
        expect(
          (yield* Effect.promise(async () => worker.request(path)))?.status
        ).toBe(200);
        expect(worker.fetched).toEqual([path, path]);
      })
  );

  test("leaves pages, the API and other origins to the network", () => {
    const worker = startWorker();
    expect(worker.request("/app/")).toBeUndefined();
    expect(worker.request("/api/v1/cards")).toBeUndefined();
    expect(worker.request("/app/assets/index-A1.js", "POST")).toBeUndefined();
    expect(worker.kept()).toEqual([]);
  });

  it.live("keeps the files a page loaded before the worker ran", () =>
    Effect.gen(function* () {
      const worker = startWorker();
      yield* worker.post({
        type: APP_ASSETS_MESSAGE,
        urls: [
          `${ORIGIN}/app/assets/react-B2.js`,
          `${ORIGIN}/app/assets/globals-C3.css`,
          "https://elsewhere.test/app/assets/x.js",
          `${ORIGIN}/app/`,
          42,
        ],
      });
      expect(worker.kept()).toEqual([
        "/app/assets/react-B2.js",
        "/app/assets/globals-C3.css",
      ]);
      yield* worker.post({
        type: APP_ASSETS_MESSAGE,
        urls: [`${ORIGIN}/app/assets/react-B2.js`],
      });
      expect(worker.fetched).toEqual([
        "/app/assets/react-B2.js",
        "/app/assets/globals-C3.css",
      ]);
    })
  );

  it.live("claims a page that says it's open", () =>
    Effect.gen(function* () {
      const worker = startWorker();
      yield* worker.post({ type: "something else", urls: [] });
      expect(worker.claims()).toBe(0);
      yield* worker.post({ type: APP_ASSETS_MESSAGE, urls: [] });
      expect(worker.claims()).toBe(1);
    })
  );

  it.live("keeps the files even when the claim is refused", () =>
    Effect.gen(function* () {
      const worker = startWorker(false, true);
      const paths = ["/app/assets/a-1.js", "/app/assets/b-2.js"];
      yield* worker.post({
        type: APP_ASSETS_MESSAGE,
        urls: paths.map((path) => `${ORIGIN}${path}`),
      });
      expect(worker.kept()).toEqual(paths);
    })
  );

  it.live("keeps at most the limit, dropping the oldest", () =>
    Effect.gen(function* () {
      const worker = startWorker();
      const urls = Array.from(
        { length: APP_ASSETS_LIMIT + 3 },
        (_, index) => `${ORIGIN}/app/assets/chunk-${index}.js`
      );
      yield* worker.post({ type: APP_ASSETS_MESSAGE, urls });
      const kept = worker.kept();
      expect(kept.length).toBe(APP_ASSETS_LIMIT);
      expect(kept[0]).toBe("/app/assets/chunk-3.js");
    })
  );
});
