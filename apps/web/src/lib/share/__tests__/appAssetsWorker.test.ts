import { describe, expect, test } from "bun:test";
import { APP_ASSETS_LIMIT, APP_ASSETS_MESSAGE } from "../appAssets";
import { shareWorkerSource } from "../shareWorker";

type Listener = (event: Record<string, unknown>) => void;
const ORIGIN = "https://teak.test";

const startWorker = (stale = false) => {
  const listeners = new Map<string, Listener>();
  const caches = new Map<string, Map<string, Response>>();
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
  const scope = {
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, listener),
    clients: { claim: () => Promise.resolve() },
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
  const post = async (data: unknown) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get("message")?.({
      data,
      waitUntil: (value: Promise<unknown>) => {
        done = value;
      },
    });
    await done;
  };
  const kept = () =>
    [...(caches.get("teak-app-assets-v1")?.keys() ?? [])].map(
      (url) => new URL(url).pathname
    );
  return { fetched, kept, post, request };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the app's files in the service worker", () => {
  test("answer from its cache once they've been fetched", async () => {
    const worker = startWorker();
    const first = await worker.request("/app/assets/index-A1.js");
    expect(await first?.text()).toBe(
      `code of ${ORIGIN}/app/assets/index-A1.js`
    );
    await settle();
    const again = await worker.request("/app/assets/index-A1.js");
    expect(await again?.text()).toBe(
      `code of ${ORIGIN}/app/assets/index-A1.js`
    );
    expect(worker.fetched).toEqual(["/app/assets/index-A1.js"]);
  });

  test("a cached 404 is revalidated once and the recovered file is kept", async () => {
    const worker = startWorker(true);
    const path = "/app/assets/lazy-A.js";
    expect((await worker.request(path))?.status).toBe(200);
    await settle();
    expect((await worker.request(path))?.status).toBe(200);
    expect(worker.fetched).toEqual([path, path]);
  });

  test("leaves pages, the API and other origins to the network", () => {
    const worker = startWorker();
    expect(worker.request("/app/")).toBeUndefined();
    expect(worker.request("/api/v1/cards")).toBeUndefined();
    expect(worker.request("/app/assets/index-A1.js", "POST")).toBeUndefined();
    expect(worker.kept()).toEqual([]);
  });

  test("keeps the files a page loaded before the worker ran", async () => {
    const worker = startWorker();
    await worker.post({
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
    await worker.post({
      type: APP_ASSETS_MESSAGE,
      urls: [`${ORIGIN}/app/assets/react-B2.js`],
    });
    expect(worker.fetched).toEqual([
      "/app/assets/react-B2.js",
      "/app/assets/globals-C3.css",
    ]);
  });

  test("keeps at most the limit, dropping the oldest", async () => {
    const worker = startWorker();
    const urls = Array.from(
      { length: APP_ASSETS_LIMIT + 3 },
      (_, index) => `${ORIGIN}/app/assets/chunk-${index}.js`
    );
    await worker.post({ type: APP_ASSETS_MESSAGE, urls });
    const kept = worker.kept();
    expect(kept.length).toBe(APP_ASSETS_LIMIT);
    expect(kept[0]).toBe("/app/assets/chunk-3.js");
  });
});
