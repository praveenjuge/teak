import { describe, expect, test } from "bun:test";
import { TAG_OPERATION_STALL_MS } from "@teak/shared/cards/tags";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect, identity, Stream } from "effect";
import {
  createTeakClient,
  type TagOperation,
  type TeakApiError,
  waitFor,
} from "./index";

type Route = (request: Request) => Response | Promise<Response>;

const clientFor = (routes: Record<string, Route>, seen: string[] = []) =>
  createTeakClient({
    baseUrl: "https://api.example",
    retries: 0,
    tokenProvider: { getAccessToken: () => "token" },
    fetch: ((input: string, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const key = `${request.method} ${url.origin === "https://api.example" ? url.pathname : url.href}`;
      if (init?.signal?.aborted) {
        return Promise.reject(new DOMException("aborted", "AbortError"));
      }
      seen.push(`${key}${url.search}`);
      const route = routes[key];
      return route
        ? Promise.resolve(route(request))
        : Promise.reject(new Error(`no route for ${key}`));
    }) as typeof fetch,
  });

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error as TeakApiError
  );

describe("cards.createFromFile", () => {
  const uploadRoutes = (bodies: unknown[]): Record<string, Route> => ({
    "POST /v1/uploads": (request) =>
      Effect.runPromise(
        Effect.gen(function* () {
          bodies.push(yield* Effect.promise(() => request.json()));
          return Response.json({
            expiresIn: 60,
            fileKey: "uploads/1",
            maxFileSize: 100,
            method: "PUT",
            uploadUrl: "https://files.example/put/1",
          });
        })
      ),
    "PUT https://files.example/put/1": () =>
      new Response(null, { headers: { etag: '"e1"' } }),
    "POST /v1/cards": (request) =>
      Effect.runPromise(
        Effect.gen(function* () {
          bodies.push(yield* Effect.promise(() => request.json()));
          return Response.json({
            appUrl: "x",
            cardId: "card_1",
            status: "created",
          });
        })
      ),
  });

  it.live(
    "uploads a file, then creates its card with the type Teak reads from it",
    () =>
      Effect.gen(function* () {
        const bodies: unknown[] = [];
        const seen: string[] = [];
        const uploaded: unknown[] = [];
        const result = yield* Effect.promise(() =>
          clientFor(uploadRoutes(bodies), seen).cards.createFromFile({
            bytes: new Blob(["%PDF-1.7"], { type: "application/octet-stream" }),
            fileName: "paper.pdf",
            onUploaded: (done) => {
              uploaded.push(done);
            },
            tags: ["reading"],
          })
        );
        expect(result.cardId).toBe("card_1");
        expect(seen).toEqual([
          "POST /v1/uploads",
          "PUT https://files.example/put/1",
          "POST /v1/cards",
        ]);
        expect(bodies).toEqual([
          {
            card: { cardType: "document", tags: ["reading"] },
            fileName: "paper.pdf",
            fileSize: 8,
            mimeType: "application/pdf",
          },
          {
            cardType: "document",
            fileEtag: '"e1"',
            fileKey: "uploads/1",
            fileName: "paper.pdf",
            fileSize: 8,
            mimeType: "application/pdf",
            tags: ["reading"],
          },
        ]);
        expect(uploaded).toEqual([{ fileEtag: '"e1"', fileKey: "uploads/1" }]);
      })
  );

  const made = { appUrl: "https://teak.example/c", cardId: "card_2" };

  it.live("answers the card Teak made as the file landed", () =>
    Effect.gen(function* () {
      const bodies: unknown[] = [];
      const seen: string[] = [];
      const uploaded: unknown[] = [];
      const routes = uploadRoutes(bodies);
      routes["PUT https://files.example/put/1"] = () =>
        Response.json({ data: { key: "uploads/1", ...made }, ok: true });
      const result = yield* Effect.promise(() =>
        clientFor(routes, seen).cards.createFromFile(
          {
            bytes: new Uint8Array([1, 2, 3]),
            fileName: "photo.png",
            notes: "a note",
            onUploaded: (done) => {
              uploaded.push(done);
            },
          },
          { idempotencyKey: "save-1" }
        )
      );
      expect(result).toEqual({ ...made, status: "created" });
      expect(seen).toEqual([
        "POST /v1/uploads",
        "PUT https://files.example/put/1",
      ]);
      expect(bodies).toEqual([
        expect.objectContaining({
          card: { cardType: "image", notes: "a note", saveId: "save-1" },
        }),
      ]);
      expect(uploaded).toEqual([{ fileKey: "uploads/1" }]);
    })
  );

  it.live("sends nothing for a save whose card is already made", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const routes = uploadRoutes([]);
      routes["POST /v1/uploads"] = () =>
        Response.json({
          expiresIn: 60,
          fileKey: "uploads/1",
          maxFileSize: 100,
          method: "PUT",
          uploadUrl: "https://files.example/put/1",
          ...made,
        });
      const result = yield* Effect.promise(() =>
        clientFor(routes, seen).cards.createFromFile(
          { bytes: new Uint8Array([1, 2, 3]), fileName: "photo.png" },
          { idempotencyKey: "save-1" }
        )
      );
      expect(result.cardId).toBe("card_2");
      expect(seen).toEqual(["POST /v1/uploads"]);
    })
  );

  it.live(
    "sends a file under Teak's type when its own is a system's name",
    () =>
      Effect.gen(function* () {
        const bodies: unknown[] = [];
        yield* Effect.promise(() =>
          clientFor(uploadRoutes(bodies), []).cards.createFromFile({
            bytes: new Blob(["fig"], { type: "application/x-xfig" }),
            fileName: "design.fig",
          })
        );
        expect(bodies).toEqual([
          expect.objectContaining({ mimeType: "application/octet-stream" }),
          expect.objectContaining({ mimeType: "application/octet-stream" }),
        ]);
      })
  );

  it.live(
    "an earlier attempt's upload creates the card without uploading again",
    () =>
      Effect.gen(function* () {
        const seen: string[] = [];
        yield* Effect.promise(() =>
          clientFor(uploadRoutes([]), seen).cards.createFromFile({
            bytes: new Uint8Array([1, 2, 3]),
            fileName: "photo.png",
            uploaded: { fileKey: "uploads/0" },
          })
        );
        expect(seen).toEqual(["POST /v1/cards"]);
      })
  );

  it.live("a cancelled save stops before the next step and makes no card", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const controller = new AbortController();
      const routes = uploadRoutes([]);
      const put = routes["PUT https://files.example/put/1"];
      routes["PUT https://files.example/put/1"] = (request) => {
        controller.abort();
        return put(request);
      };
      const error = yield* Effect.promise(() =>
        rejection(
          clientFor(routes, seen).cards.createFromFile(
            { bytes: new Uint8Array([1, 2, 3]), fileName: "photo.png" },
            { signal: controller.signal }
          )
        )
      );
      expect(error).toBeDefined();
      expect(seen).toEqual([
        "POST /v1/uploads",
        "PUT https://files.example/put/1",
      ]);
    })
  );

  it.live("an already-cancelled save sends nothing", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const controller = new AbortController();
      controller.abort();
      yield* Effect.promise(() =>
        rejection(
          clientFor(uploadRoutes([]), seen).cards.createFromFile(
            { bytes: new Uint8Array([1, 2, 3]), fileName: "photo.png" },
            { signal: controller.signal }
          )
        )
      );
      expect(seen).toEqual([]);
    })
  );

  test.each([
    ["an empty file", new Uint8Array(), "photo.png", "FILE_TOO_LARGE"],
    [
      "a type Teak can't save",
      new Uint8Array([1]),
      "tool.exe",
      "UNSUPPORTED_TYPE",
    ],
  ])("refuses %s before uploading anything", (_label, bytes, fileName, code) =>
    runTest(
      Effect.gen(function* () {
        const seen: string[] = [];
        const error = yield* Effect.promise(() =>
          rejection(
            clientFor(uploadRoutes([]), seen).cards.createFromFile({
              bytes,
              fileName,
            })
          )
        );
        expect(error.code as string).toBe(code);
        expect(seen).toEqual([]);
      })
    )
  );
});

describe("cards.pages", () => {
  it.live("follows each page's cursor until the listing ends", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const client = clientFor(
        {
          "GET /v1/cards": (request) => {
            const cursor = new URL(request.url).searchParams.get("cursor");
            const next = { c0: "c1", c1: "c2" }[cursor ?? "c0"] ?? null;
            return Response.json({
              items: [{ id: cursor ?? "c0" }],
              pageInfo: { hasMore: next !== null, nextCursor: next },
            });
          },
        },
        seen
      );
      const pages = yield* Stream.runCollect(
        Stream.fromAsyncIterable(client.cards.pages({ tag: "x" }), identity)
      );
      expect(
        pages.flatMap((page) => page.items.map((item) => item.id))
      ).toEqual(["c0", "c1", "c2"]);
      expect(seen).toHaveLength(3);
    })
  );

  it.live("stops fetching when the caller stops reading", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const client = clientFor(
        {
          "GET /v1/cards": () =>
            Response.json({
              items: [],
              pageInfo: { hasMore: true, nextCursor: "more" },
            }),
        },
        seen
      );
      yield* Stream.runHead(
        Stream.fromAsyncIterable(client.cards.pages(), identity)
      );
      expect(seen).toHaveLength(1);
    })
  );
});

describe("waiting for background work", () => {
  const operation = (overrides: Partial<TagOperation>): TagOperation => ({
    changed: 0,
    completedAt: null,
    createdAt: Date.now(),
    error: null,
    from: "a",
    id: "op_1",
    kind: "rename",
    processed: 0,
    status: "running",
    to: "b",
    total: 2,
    updatedAt: Date.now(),
    ...overrides,
  });

  it.live("a tag change is read until it finishes", () =>
    Effect.gen(function* () {
      let reads = 0;
      const client = clientFor({
        "GET /v1/tags/operations/op_1": () => {
          reads += 1;
          return Response.json(
            operation({
              status: reads < 2 ? "running" : "completed",
              changed: 2,
            })
          );
        },
      });
      const done = yield* Effect.promise(() =>
        client.tags.waitFor(operation({}), { intervalMs: 1 })
      );
      expect(done.status).toBe("completed");
      expect(reads).toBe(2);
    })
  );

  it.live("a tag change that stopped making progress comes back failed", () =>
    Effect.gen(function* () {
      const stalled = operation({
        updatedAt: Date.now() - TAG_OPERATION_STALL_MS - 1000,
      });
      const done = yield* Effect.promise(() =>
        clientFor({}).tags.waitFor(stalled, { intervalMs: 1 })
      );
      expect(done.status).toBe("failed");
    })
  );

  it.live("gives up at the timeout with the caller's error", () =>
    Effect.gen(function* () {
      const error = yield* Effect.promise(() =>
        rejection(
          waitFor(0, {
            intervalMs: 5,
            refresh: (value) => Promise.resolve(value + 1),
            running: () => true,
            timedOut: () => new Error("still going"),
            timeoutMs: 20,
          })
        )
      );
      expect(error.message).toBe("still going");
    })
  );

  it.live("an abort during a read ends the wait with the signal's reason", () =>
    Effect.gen(function* () {
      const controller = new AbortController();
      const error = yield* Effect.promise(() =>
        rejection(
          waitFor(0, {
            intervalMs: 1,
            refresh: () => {
              setTimeout(() => controller.abort(new Error("cancelled")), 5);
              return new Promise<number>(() => {
                // A read that never answers.
              });
            },
            running: () => true,
            signal: controller.signal,
            timeoutMs: 60_000,
          })
        )
      );
      expect(error.message).toBe("cancelled");
    })
  );
});

describe("exports.waitFor", () => {
  const stuck = () =>
    new Promise<Response>(() => {
      // The first status read never answers.
    });

  it.live("gives up at the timeout while the first read is pending", () =>
    Effect.gen(function* () {
      const error = yield* Effect.promise(() =>
        rejection(
          clientFor({ "GET /v1/exports/latest": stuck }).exports.waitFor({
            timeoutMs: 20,
          })
        )
      );
      expect(error.code).toBe("TIMEOUT");
    })
  );

  it.live(
    "a wait that stops before its first read leaves no unhandled rejection",
    () =>
      Effect.gen(function* () {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on("unhandledRejection", onUnhandled);
        yield* Effect.gen(function* () {
          const controller = new AbortController();
          controller.abort(new Error("cancelled"));
          const error = yield* Effect.promise(() =>
            rejection(
              clientFor({
                "GET /v1/exports/latest": () =>
                  new Promise<Response>((_, reject) =>
                    setTimeout(() => reject(new Error("network down")), 5)
                  ),
              }).exports.waitFor({ signal: controller.signal })
            )
          );
          expect(error.message).toBe("cancelled");
          yield* Effect.promise(
            () => new Promise((resolve) => setTimeout(resolve, 50))
          );
          expect(unhandled).toEqual([]);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              process.off("unhandledRejection", onUnhandled);
            })
          )
        );
      })
  );

  it.live("an abort ends the wait while the first read is pending", () =>
    Effect.gen(function* () {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("cancelled")), 5);
      const error = yield* Effect.promise(() =>
        rejection(
          clientFor({ "GET /v1/exports/latest": stuck }).exports.waitFor({
            signal: controller.signal,
            timeoutMs: 60_000,
          })
        )
      );
      expect(error.message).toBe("cancelled");
    })
  );
});

it.live("a cancelled bulk request sends nothing", () =>
  Effect.gen(function* () {
    const seen: string[] = [];
    const controller = new AbortController();
    controller.abort();
    yield* Effect.promise(() =>
      rejection(
        clientFor(
          { "POST /v1/cards/bulk": () => Response.json({ results: [] }) },
          seen
        ).cards.bulk("delete", [{ cardId: "c1" }], {
          signal: controller.signal,
        })
      )
    );
    expect(seen).toEqual([]);
  })
);

it.live("a caller's signal cancels a listing", () =>
  Effect.gen(function* () {
    const client = createTeakClient({
      baseUrl: "https://api.example",
      retries: 0,
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_input: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          );
        })) as typeof fetch,
    });
    const controller = new AbortController();
    const listing = client.cards.list({}, { signal: controller.signal });
    controller.abort();
    expect((yield* Effect.promise(() => rejection(listing))).code).toBe(
      "TIMEOUT"
    );
  })
);
