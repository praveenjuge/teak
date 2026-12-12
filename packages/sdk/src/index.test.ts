import { describe, expect, test } from "bun:test";
import {
  buildCardsSearchParams,
  createTeakClient,
  parseTags,
  type TeakApiError,
} from "./index";

describe("teak-sdk", () => {
  test("normalizes search params", () => {
    expect(
      buildCardsSearchParams({
        limit: 500,
        query: " hi ",
        sort: "oldest",
        tag: "ux",
      })
    ).toBe("q=hi&tag=ux&sort=oldest&limit=100");
  });

  test("an empty id rejects with INVALID_INPUT and sends nothing", async () => {
    const urls: string[] = [];
    const client = createTeakClient({
      fetch: ((input: unknown) => {
        urls.push(String(input));
        return Promise.resolve(Response.json({}));
      }) as typeof fetch,
      tokenProvider: { getAccessToken: () => "token" },
    });
    const calls = [
      () => client.cards.get(""),
      () => client.folders.getRuleRun("folder_1", ""),
      () => client.highlights.delete(""),
    ];
    for (const call of calls) {
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = call();
      }).not.toThrow();
      const error = (await pending?.catch((caught: unknown) => caught)) as
        | TeakApiError
        | undefined;
      expect(error?.name).toBe("TeakApiError");
      expect(error?.code).toBe("INVALID_INPUT");
    }
    expect(urls).toEqual([]);
  });

  test("asks for best-match order", () => {
    expect(buildCardsSearchParams({ query: "x", sort: "relevance" })).toBe(
      "q=x&sort=relevance&limit=50"
    );
    expect(buildCardsSearchParams({ query: "x", sort: "newest" })).toBe(
      "q=x&limit=50"
    );
  });

  test("reads a card's links and backlinks, defaulting to none", async () => {
    const bodies = [
      {
        backlinks: [{ id: "card_3", missing: false, title: "C", type: "text" }],
        backlinksTruncated: true,
        content: "",
        id: "card_1",
        links: [{ id: "card_2", missing: true, title: null, type: null }],
        linksTruncated: false,
      },
      { content: "", id: "card_1" },
    ];
    const urls: string[] = [];
    const client = createTeakClient({
      baseUrl: "https://api.example",
      fetch: ((input: unknown) => {
        urls.push(String(input));
        return Promise.resolve(Response.json(bodies.shift()));
      }) as typeof fetch,
      tokenProvider: { getAccessToken: () => "token" },
    });
    expect(await client.cards.links("card_1")).toEqual({
      backlinks: [{ id: "card_3", missing: false, title: "C", type: "text" }],
      backlinksTruncated: true,
      links: [{ id: "card_2", missing: true, title: null, type: null }],
      linksTruncated: false,
    });
    expect(urls[0]).toBe("https://api.example/v1/cards/card_1");
    expect(await client.cards.links("card_1")).toEqual({
      backlinks: [],
      backlinksTruncated: false,
      links: [],
      linksTruncated: false,
    });
  });

  test("sends a search mode other than the API's hybrid default", () => {
    expect(buildCardsSearchParams({ query: "nook", mode: "semantic" })).toBe(
      "q=nook&mode=semantic&limit=50"
    );
    expect(buildCardsSearchParams({ query: "nook", mode: "hybrid" })).toBe(
      "q=nook&limit=50"
    );
  });

  test("deduplicates tags", () => {
    expect(parseTags("a, b,a,,")).toEqual(["a", "b"]);
  });

  test.each(["throw", "reject"])(
    "keeps the original token provider error on %s",
    async (mode) => {
      const error = new Error("credential store unavailable");
      const client = createTeakClient({
        baseUrl: "https://api.example",
        tokenProvider: {
          getAccessToken: () => {
            if (mode === "throw") {
              throw error;
            }
            return Promise.reject(error);
          },
        },
      });
      await expect(client.tags.list()).rejects.toBe(error);
    }
  );

  test("refreshes once on unauthorized responses", async () => {
    const calls: string[] = [];
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: {
        getAccessToken: () => "old",
        onUnauthorized: () => "new",
      },
      fetch: ((_url, init) => {
        calls.push(new Headers(init?.headers).get("authorization") || "");
        return Promise.resolve(
          calls.length === 1
            ? new Response(
                JSON.stringify({ code: "UNAUTHORIZED", error: "Expired" }),
                { status: 401 }
              )
            : new Response(JSON.stringify({ items: [] }), { status: 200 })
        );
      }) as typeof fetch,
    });
    await expect(client.tags.list()).resolves.toEqual({ items: [] });
    expect(calls).toEqual(["Bearer old", "Bearer new"]);
  });

  test("maps request timeouts", async () => {
    const client = createTeakClient({
      baseUrl: "https://api.example",
      timeoutMs: 1,
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          );
        })) as typeof fetch,
    });
    await expect(client.tags.list()).rejects.toMatchObject({
      code: "TIMEOUT",
    } satisfies Partial<TeakApiError>);
  });

  test("times out a response whose body stalls after its headers", async () => {
    let cancelled = false;
    const client = createTeakClient({
      baseUrl: "https://api.example",
      timeoutMs: 5,
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_input: unknown) =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"items":'));
              },
              cancel() {
                cancelled = true;
              },
            }),
            { status: 200 }
          )
        )) as unknown as typeof fetch,
    });
    const outcome = await Promise.race([
      client.tags.list().then(
        () => "resolved",
        (error: unknown) => error
      ),
      new Promise((resolve) =>
        setTimeout(() => resolve("still waiting"), 1000)
      ),
    ]);
    expect(outcome).toMatchObject({
      code: "TIMEOUT",
    } satisfies Partial<TeakApiError>);
    expect(cancelled).toBe(true);
  });

  test("sends direct upload content length when known", async () => {
    const seenHeaders: Record<string, string | null> = {};
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_url, init) => {
        const headers = new Headers(init?.headers);
        seenHeaders.contentLength = headers.get("content-length");
        seenHeaders.contentType = headers.get("content-type");
        return Promise.resolve(
          new Response(null, {
            headers: { ETag: '"upload-etag"' },
            status: 200,
          })
        );
      }) as typeof fetch,
    });

    const uploaded = await client.uploads.putFile(
      "https://upload.example",
      new Uint8Array([1, 2, 3]),
      "image/png"
    );

    expect(seenHeaders).toEqual({
      contentLength: "3",
      contentType: "image/png",
    });
    expect(uploaded).toEqual({ fileEtag: '"upload-etag"' });
  });

  test("parses the backwards-compatible upload response contract", async () => {
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_input: unknown) =>
        Promise.resolve(
          Response.json({
            expiresIn: 600,
            fileKey: "users/u/cards/pending/file/source.tsx",
            maxFileSize: 100 * 1024 * 1024,
            method: "PUT",
            uploadUrl: "https://upload.example",
          })
        )) as unknown as typeof fetch,
    });

    await expect(
      client.uploads.create({
        fileName: "source.tsx",
        fileSize: 12,
        mimeType: "text/tsx",
      })
    ).resolves.toMatchObject({ method: "PUT", maxFileSize: 104_857_600 });
  });

  test("create reads a re-save: still created, with resaved and the card's savedAt", async () => {
    // A re-save keeps `status: "created"`, which is all `cards.create` checks,
    // so SDKs and CLIs released before re-saves parse it as a plain create.
    const body = {
      appUrl: "https://app.example/?card=card_1",
      card: { createdAt: 1, id: "card_1", savedAt: 2 },
      cardId: "card_1",
      resaved: true,
      status: "created",
      wasArchived: true,
    };
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_input: unknown) =>
        Promise.resolve(Response.json(body))) as typeof fetch,
    });

    const created = await client.cards.create({
      url: "https://example.com/post?utm_source=x",
    });
    expect(created).toEqual(body as typeof created);
    expect(created.resaved).toBe(true);
    expect(created.wasArchived).toBe(true);
    expect(created.card?.savedAt).toBe(2);
  });

  test("create still refuses an answer that isn't created", async () => {
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_input: unknown) =>
        Promise.resolve(
          Response.json({ cardId: "card_1", status: "resaved" })
        )) as typeof fetch,
    });

    await expect(
      client.cards.create({ url: "https://example.com" })
    ).rejects.toMatchObject({ code: "PARSE_ERROR" });
  });

  test("sends explicit raw Markdown without changing bytes", async () => {
    let requestBody: any;
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((_url, init) => {
        requestBody = JSON.parse(String(init?.body));
        return Promise.resolve(
          Response.json({
            appUrl: "https://app.example/?card=card_text",
            cardId: "card_text",
            status: "created",
          })
        );
      }) as typeof fetch,
    });
    const content = "\uFEFF  # SDK\r\n\r\nBody  \n";

    await client.cards.create({ cardType: "text", content });

    expect(requestBody).toEqual({ cardType: "text", content });
  });

  test("sends Trash and visual filters as repeatable query parameters", () => {
    expect(
      buildCardsSearchParams({
        hex: ["#112233"],
        hue: ["blue", "teal"],
        style: "minimal",
        trashed: true,
        type: ["image", "link"],
      })
    ).toBe(
      "type=image&type=link&style=minimal&hue=blue&hue=teal&hex=%23112233&trashed=true&limit=50"
    );
  });

  const recordingClient = (
    respond: () => Response = () => new Response(null, { status: 204 })
  ) => {
    const seen: Array<{ headers: Headers; method: string; url: string }> = [];
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: { getAccessToken: () => "token" },
      fetch: ((url, init) => {
        seen.push({
          headers: new Headers(init?.headers),
          method: String(init?.method),
          url: String(url),
        });
        return Promise.resolve(respond());
      }) as typeof fetch,
    });
    return { client, seen };
  };

  test("restores, deletes permanently, and only then skips Trash", async () => {
    const { client, seen } = recordingClient();
    await client.cards.restore("c1");
    await client.cards.delete("c1");
    await client.cards.delete("c1", { permanent: true });
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual([
      "POST https://api.example/v1/cards/c1/restore",
      "DELETE https://api.example/v1/cards/c1",
      "DELETE https://api.example/v1/cards/c1?permanent=true",
    ]);
  });

  test("a malformed rule run is a parse error", async () => {
    const client = createTeakClient({
      baseUrl: "https://api.example",
      tokenProvider: { getAccessToken: () => "token" },
      fetch: (() =>
        Promise.resolve(Response.json({ id: 1 }))) as unknown as typeof fetch,
    });
    await expect(
      client.folders.getRuleRun("f1", "run_1")
    ).rejects.toMatchObject({ code: "PARSE_ERROR" });
  });

  test("sends an idempotency key only when one is given", async () => {
    const { client, seen } = recordingClient(() =>
      Response.json({ appUrl: "https://app/", cardId: "c1", status: "created" })
    );
    await client.cards.create({ content: "a" }, { idempotencyKey: "step-1" });
    await client.cards.create({ content: "b" });
    expect(seen[0]?.headers.get("Idempotency-Key")).toBe("step-1");
    expect(seen[1]?.headers.has("Idempotency-Key")).toBe(false);
  });

  test("reports the request ID from the response header on errors", async () => {
    const { client } = recordingClient(
      () =>
        new Response(
          JSON.stringify({ code: "NOT_FOUND", error: "Card not found" }),
          {
            headers: { "X-Request-Id": "req_123" },
            status: 404,
          }
        )
    );
    const error = (await client.cards
      .get("missing")
      .catch((e) => e)) as TeakApiError;
    expect(error.code).toBe("NOT_FOUND");
    expect(error.requestId).toBe("req_123");
  });

  test.each([
    [401, "UNAUTHORIZED"],
    [502, "INTERNAL_ERROR"],
  ] as const)(
    "names an HTML %i by its status, not as malformed JSON",
    async (status, code) => {
      const { client } = recordingClient(
        () =>
          new Response("<html>Bad gateway</html>", {
            headers: { "Content-Type": "text/html", "Retry-After": "60" },
            status,
          })
      );
      const error = (await client.cards
        .get("c1")
        .catch((e) => e)) as TeakApiError;
      expect(error.code).toBe(code);
      expect(error.status).toBe(status);
    }
  );

  test("reads the retry time from Retry-After when the body has none", async () => {
    const before = Date.now();
    const { client } = recordingClient(
      () =>
        new Response("slow down", {
          headers: { "Retry-After": "30" },
          status: 429,
        })
    );
    const error = (await client.cards.list().catch((e) => e)) as TeakApiError;
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.retryAt).toBeGreaterThanOrEqual(before + 30_000);
  });

  test("reads again after a busy 503, waiting as long as Retry-After asks", async () => {
    const answers = [
      Response.json(
        { code: "SERVICE_UNAVAILABLE", error: "Busy" },
        { headers: { "Retry-After": "0" }, status: 503 }
      ),
      Response.json({ content: "", id: "c1" }),
    ];
    const { client, seen } = recordingClient(() => answers.shift() as Response);
    expect((await client.cards.get("c1")).id).toBe("c1");
    expect(seen).toHaveLength(2);
  });

  test("reads again after a network error", async () => {
    let calls = 0;
    const client = createTeakClient({
      baseUrl: "https://api.example",
      fetch: (() => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError("socket hang up"))
          : Promise.resolve(Response.json({ content: "", id: "c1" }));
      }) as unknown as typeof fetch,
      tokenProvider: { getAccessToken: () => "token" },
    });
    expect((await client.cards.get("c1")).id).toBe("c1");
    expect(calls).toBe(2);
  });

  test("gives up after its retries, with the last answer's error", async () => {
    const { client, seen } = recordingClient(() =>
      Response.json(
        { code: "SERVICE_UNAVAILABLE", error: "Busy" },
        { headers: { "Retry-After": "0" }, status: 503 }
      )
    );
    const error = (await client.cards
      .get("c1")
      .catch((e) => e)) as TeakApiError;
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    expect(seen).toHaveLength(3);
  });

  test("doesn't wait out a rate limit longer than a few seconds", async () => {
    const { client, seen } = recordingClient(() =>
      Response.json(
        { code: "RATE_LIMITED", error: "Slow down" },
        { headers: { "Retry-After": "60" }, status: 429 }
      )
    );
    const error = (await client.cards.list().catch((e) => e)) as TeakApiError;
    expect(error.code).toBe("RATE_LIMITED");
    expect(seen).toHaveLength(1);
  });

  test("sends a write again only when it carries an idempotency key", async () => {
    const busy = () =>
      Response.json(
        { code: "SERVICE_UNAVAILABLE", error: "Busy" },
        { headers: { "Retry-After": "0" }, status: 503 }
      );
    const plain = recordingClient(busy);
    await plain.client.cards.create({ content: "a" }).catch(() => undefined);
    expect(plain.seen).toHaveLength(1);

    const answers = [
      busy(),
      Response.json({
        appUrl: "https://app/",
        cardId: "c1",
        status: "created",
      }),
    ];
    const keyed = recordingClient(() => answers.shift() as Response);
    const created = await keyed.client.cards.create(
      { content: "a" },
      { idempotencyKey: "k1" }
    );
    expect(created.cardId).toBe("c1");
    expect(keyed.seen).toHaveLength(2);
  });

  test("doesn't retry a 4xx answer", async () => {
    const { client, seen } = recordingClient(() =>
      Response.json({ code: "INVALID_INPUT", error: "Bad" }, { status: 400 })
    );
    const error = (await client.cards.list().catch((e) => e)) as TeakApiError;
    expect(error.code).toBe("INVALID_INPUT");
    expect(seen).toHaveLength(1);
  });

  test("setThumbnail needs a MIME type for bytes and sends nothing", async () => {
    const { client, seen } = recordingClient();
    await expect(
      client.cards.setThumbnail("card_1", new Uint8Array([1]))
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(seen).toEqual([]);
  });
});
