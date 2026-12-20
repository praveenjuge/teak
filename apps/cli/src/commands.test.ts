import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env, serve, spawn } from "bun";
import { EXIT } from "./runtime";

const configHome = mkdtempSync(join(tmpdir(), "teak-cli-commands-"));
const workDirectory = mkdtempSync(join(tmpdir(), "teak-cli-work-"));
const API_KEY = "teak_test_key";

const card = (id: string, overrides: Record<string, unknown> = {}) => ({
  aiSummary: null,
  aiTags: [],
  aiTranscript: null,
  appUrl: `https://teakvault.com/app/?card=${id}`,
  colors: [],
  content: `Content of ${id}`,
  createdAt: Date.UTC(2026, 0, 2, 3, 4, 5),
  id,
  isFavorited: false,
  notes: null,
  tags: [],
  type: "text",
  updatedAt: Date.UTC(2026, 0, 3, 3, 4, 5),
  url: null,
  ...overrides,
});

const json = (body: unknown, status = 200) => Response.json(body, { status });

type Route = (request: Request, url: URL) => Response | Promise<Response>;
const routes = new Map<string, Route>();
const requests: {
  auth: string | null;
  body: string;
  idempotencyKey: string | null;
  method: string;
  path: string;
}[] = [];

const server = serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    requests.push({
      auth: request.headers.get("authorization"),
      body: await request.clone().text(),
      idempotencyKey: request.headers.get("idempotency-key"),
      method: request.method,
      path: `${url.pathname}${url.search}`,
    });
    const route = routes.get(`${request.method} ${url.pathname}`);
    return route
      ? route(request, url)
      : json({ code: "NOT_FOUND", error: "No such route" }, 404);
  },
});

afterAll(() => {
  server.stop();
  rmSync(configHome, { force: true, recursive: true });
  rmSync(workDirectory, { force: true, recursive: true });
});

beforeEach(() => {
  routes.clear();
  requests.length = 0;
});

const teakWithEnv = async (
  extraEnv: Record<string, string>,
  ...args: string[]
) => {
  const child = spawn(
    [process.execPath, "run", join(import.meta.dir, "index.ts"), ...args],
    {
      cwd: workDirectory,
      env: {
        ...env,
        TEAK_API_KEY: API_KEY,
        TEAK_API_URL: server.url.toString(),
        XDG_CONFIG_HOME: configHome,
        ...extraEnv,
      },
      stderr: "pipe",
      stdout: "pipe",
      timeout: 15_000,
    }
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stderr, stdout };
};
const teak = (...args: string[]) => teakWithEnv({}, ...args);

const teakWithStdin = async (
  input: string,
  keepOpen: boolean,
  ...args: string[]
) => {
  const child = spawn(
    [process.execPath, "run", join(import.meta.dir, "index.ts"), ...args],
    {
      cwd: workDirectory,
      env: {
        ...env,
        TEAK_API_KEY: API_KEY,
        TEAK_API_URL: server.url.toString(),
        XDG_CONFIG_HOME: configHome,
      },
      stderr: "pipe",
      stdin: "pipe",
      stdout: "pipe",
      timeout: 15_000,
    }
  );
  child.stdin.write(input);
  if (!keepOpen) {
    child.stdin.end();
  }
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (keepOpen) {
    child.stdin.end();
  }
  return { code, stderr, stdout };
};

describe("teak cards", () => {
  test("lists cards one per line and reports the next cursor", async () => {
    routes.set("GET /v1/cards", () =>
      json({
        items: [card("card_a", { tags: ["design"] }), card("card_b")],
        pageInfo: { hasMore: true, nextCursor: "cursor_2" },
      })
    );

    const result = await teak("cards", "list");

    expect(result.code).toBe(0);
    const lines = result.stdout.trim().split("\n");
    expect(lines).toHaveLength(2);
    // Piped: every field in full, tab-separated, the time in ISO UTC.
    expect(lines[0]).toBe(
      "card_a\ttext\tContent of card_a\tdesign\t2026-01-02T03:04:05.000Z\t"
    );
    expect(lines[1]).toStartWith("card_b\t");
    expect(result.stderr).toContain("Next page: --next cursor_2");
    expect(requests[0]?.auth).toBe(`Bearer ${API_KEY}`);
  });
});

const noContent = () => new Response(null, { status: 204 });
/**
 * POST /v1/cards/bulk answering each item by its card id: a success, or the
 * code and message given for that id.
 */
const bulkAnswers =
  (failures: Record<string, [code: string, error: string]> = {}): Route =>
  async (request) => {
    const { items, operation } = (await request.json()) as {
      items: { cardId: string }[];
      operation: string;
    };
    const results = items.map(({ cardId }, index) => {
      const failure = failures[cardId];
      return failure
        ? { code: failure[0], error: failure[1], index, status: "error" }
        : { cardId, index, status: "success" };
    });
    const failedIds = items
      .map(({ cardId }) => cardId)
      .filter((cardId) => failures[cardId]);
    return json({
      failedIds,
      operation,
      results,
      summary: {
        failed: failedIds.length,
        succeeded: items.length - failedIds.length,
        total: items.length,
      },
    });
  };

describe("teak parity commands", () => {
  test.each([
    ["--limit", "10abc"],
    ["--limit", "2.5"],
  ])("rejects %s %s before sending a request", async (flag, value) => {
    const result = await teak("ls", flag, value);
    expect(result.code).toBe(EXIT.usage);
    expect(requests).toHaveLength(0);
  });

  test("search sends operators in q, and an unquoted exclusion says how to pass it", async () => {
    routes.set("GET /v1/cards", () =>
      json({ items: [], pageInfo: { hasMore: false, nextCursor: null } })
    );
    expect((await teak("search", "design -tag:old OR x")).code).toBe(0);
    expect((await teak("search", "--", "-tag:old")).code).toBe(0);
    expect(
      requests.map((request) =>
        new URLSearchParams(request.path.split("?")[1]).get("q")
      )
    ).toEqual(["design -tag:old OR x", "-tag:old"]);

    const unquoted = await teak("search", "-tag:old");
    expect(unquoted.code).toBe(EXIT.usage);
    expect(unquoted.stderr).toContain(
      "Unrecognized flag: -tag:old in command teak search"
    );
    expect(unquoted.stderr).toContain('teak search "design -tag:old"');
    expect(unquoted.stderr).toContain("teak search -- -tag:old");
    const other = await teak("ls", "-bogus");
    expect(other.code).toBe(EXIT.usage);
    expect(other.stderr).toContain("Unrecognized flag: -b in command teak ls");
    expect(other.stderr).not.toContain("leave something out");
    expect((await teak("cards", "search", "-tag:old")).stderr).toContain(
      "teak search -- -tag:old"
    );
    expect(requests).toHaveLength(2);
    // Five CLI processes: past Bun's 5 s default when CI runs other suites alongside.
  }, 20_000);

  test("permanent delete needs --yes when there is no terminal to ask", async () => {
    routes.set("POST /v1/cards/bulk", bulkAnswers());
    routes.set("DELETE /v1/cards/card_a", noContent);
    const refused = await teak("rm", "card_a", "--permanent");
    expect(refused.code).toBe(EXIT.usage);
    expect(requests).toHaveLength(0);
    const deleted = await teak("rm", "card_a", "--permanent", "--yes");
    expect(deleted.code).toBe(0);
    expect(requests.at(-1)?.path).toBe("/v1/cards/card_a?permanent=true");
  });

  test("permanent delete moves the cards to Trash, then deletes each forever", async () => {
    const inTrash = new Set<string>();
    const trash = bulkAnswers();
    routes.set("POST /v1/cards/bulk", (request, url) => {
      inTrash.add("card_a");
      return trash(request, url);
    });
    routes.set("DELETE /v1/cards/card_a", () =>
      inTrash.has("card_a")
        ? noContent()
        : json(
            { code: "NOT_IN_TRASH", error: "Move the card to Trash first" },
            409
          )
    );
    const deleted = await teak("rm", "card_a", "--permanent", "--yes");
    expect(deleted.code).toBe(0);
    expect(deleted.stdout).toContain("Deleted card_a forever");
    expect(requests.map((request) => request.path)).toEqual([
      "/v1/cards/bulk",
      "/v1/cards/card_a?permanent=true",
    ]);
  });

  test("tags rm removes own and AI tags in any capitalization", async () => {
    routes.set("GET /v1/cards/card_a", () =>
      json(
        card("card_a", { tags: ["keep", "drop"], aiTags: ["Design", "Web"] })
      )
    );
    routes.set("PATCH /v1/cards/card_a", () =>
      json(card("card_a", { tags: ["keep"], aiTags: ["Web"] }))
    );
    const result = await teak("tags", "rm", "card_a", "DROP", "design");
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      tags: ["keep"],
      removeAiTags: ["Design"],
    });
    expect(result.stdout).toContain("ai tags: Web");
  });

  test("tags add keeps the case typed and skips tags the card has in any case", async () => {
    routes.set("GET /v1/cards/card_a", () =>
      json(card("card_a", { tags: ["Design"] }))
    );
    routes.set("PATCH /v1/cards/card_a", () =>
      json(card("card_a", { tags: ["Design", "GraphQL"] }))
    );
    const result = await teak("tags", "add", "card_a", "GraphQL", "design");
    expect(result.code).toBe(0);
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      tags: ["Design", "GraphQL"],
    });
  });

  test("add --file with no file there is a usage error, not a text card", async () => {
    routes.set("POST /v1/cards", () => json({ status: "created" }));
    const missing = join(workDirectory, "typo.png");

    const result = await teak("add", "caption", "--file", missing);

    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain(`no file at ${missing}`);
    expect(requests).toHaveLength(0);
  });

  test("update adds and removes palette colors as hex codes", async () => {
    routes.set("PATCH /v1/cards/card_a", () =>
      json(card("card_a", { type: "palette", colors: [{ hex: "#4ECDC4" }] }))
    );
    const result = await teak(
      "cards",
      "update",
      "card_a",
      "--add-color",
      "4ecdc4",
      "--add-color",
      "#f50",
      "--remove-color",
      "#FF6B6B"
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      addColors: ["#4ECDC4", "#FF5500"],
      removeColors: ["#FF6B6B"],
    });
  });

  test("tags rename --wait polls until every card has changed", async () => {
    const operation = (status: string, changed: number) => ({
      id: "op_1",
      kind: "rename",
      from: "design",
      to: "Design Systems",
      status,
      total: 3,
      processed: changed,
      changed,
      error: null,
      createdAt: 1,
      updatedAt: Date.now(),
      completedAt: status === "completed" ? 2 : null,
    });
    let polls = 0;
    routes.set("POST /v1/tags/rename", () =>
      json({ operationId: "op_1", ...operation("running", 0) }, 202)
    );
    routes.set("GET /v1/tags/operations/op_1", () => {
      polls += 1;
      return json(operation(polls > 1 ? "completed" : "running", polls));
    });
    const result = await teak(
      "tags",
      "rename",
      "Design",
      "Design Systems",
      "--wait"
    );
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(
      'Renamed "design" to "Design Systems" on 2 cards.'
    );
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      from: "Design",
      to: "Design Systems",
    });

    const started = await teak("tags", "rename", "Design", "Design Systems");
    expect(started.stdout).toContain("Check with: teak tags status op_1");
  });

  test("tags status --wait stops on a change that stopped making progress", async () => {
    const stalled = {
      id: "op_3",
      kind: "delete",
      from: "old",
      to: null,
      status: "running",
      total: 10,
      processed: 4,
      changed: 4,
      error: null,
      createdAt: 1,
      updatedAt: Date.now() - 10 * 60_000,
      completedAt: null,
    };
    routes.set("GET /v1/tags/operations/op_3", () => json(stalled));
    const result = await teak("tags", "status", "op_3", "--wait");
    expect(result.code).toBe(EXIT.api);
    expect(result.stdout.trim()).toBe(
      'Couldn\'t finish deleting "old". 4 of 10 cards changed.'
    );
  });

  test("tags delete needs --yes without a terminal, and a running change is refused", async () => {
    const unconfirmed = await teak("tags", "delete", "old");
    expect(unconfirmed.code).toBe(EXIT.usage);
    expect(unconfirmed.stderr).toContain("add --yes to confirm");
    expect(requests).toHaveLength(0);

    routes.set("POST /v1/tags/delete", () =>
      json(
        {
          code: "TAG_OPERATION_RUNNING",
          error: "Another tag change is still running",
        },
        409
      )
    );
    const refused = await teak("tags", "delete", "old", "--yes");
    expect(refused.code).toBe(EXIT.api);
    expect(refused.stderr).toContain("Another tag change is still running");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ tag: "old" });
  });

  test("download refuses a file link that isn't a web address", async () => {
    routes.set("GET /v1/cards/card_f", () =>
      json(
        card("card_f", { fileName: "secrets", fileUrl: "file:///etc/hosts" })
      )
    );
    const result = await teak("download", "card_f");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("isn't a web address");
    expect(existsSync(join(workDirectory, "secrets"))).toBe(false);
  });

  test("export waits for the ZIP and saves it", async () => {
    let polls = 0;
    const job = (status: string) => ({
      id: "exp_1",
      status,
      cardCount: status === "ready" ? 3 : null,
      createdAt: Date.UTC(2026, 9, 10),
      downloadUrl: status === "ready" ? `${server.url}files/export.zip` : null,
    });
    routes.set("POST /v1/exports", () => json({ job: job("pending") }, 202));
    routes.set("GET /v1/exports/latest", () => {
      polls += 1;
      return json({
        job: job(polls > 1 ? "ready" : "running"),
        canStartNew: false,
        nextAvailableAt: null,
      });
    });
    routes.set("GET /files/export.zip", () => new Response("zip-bytes"));
    const result = await teak("export", "-o", "backup.zip");
    expect(result.code).toBe(0);
    expect(readFileSync(join(workDirectory, "backup.zip"), "utf8")).toBe(
      "zip-bytes"
    );
  });

  test("export -o refuses an existing file before starting an export", async () => {
    writeFileSync(join(workDirectory, "existing.zip"), "old backup");
    const result = await teak("export", "-o", "existing.zip");
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain("--force");
    expect(requests).toHaveLength(0);
    expect(readFileSync(join(workDirectory, "existing.zip"), "utf8")).toBe(
      "old backup"
    );
  });

  test("an export that fails while waiting exits with the API error code", async () => {
    routes.set("POST /v1/exports", () =>
      json({ job: { id: "exp_2", status: "pending" } }, 202)
    );
    routes.set("GET /v1/exports/latest", () =>
      json({
        job: {
          cardCount: null,
          createdAt: Date.UTC(2026, 9, 10),
          downloadUrl: null,
          id: "exp_2",
          status: "failed",
        },
        canStartNew: true,
        nextAvailableAt: null,
      })
    );
    const result = await teak("export", "-o", "failed.zip");
    expect(result.code).toBe(EXIT.api);
    expect(existsSync(join(workDirectory, "failed.zip"))).toBe(false);
  });
});

describe("teak exit codes", () => {
  test("a missing card exits with the not-found code and a JSON error", async () => {
    routes.set("GET /v1/cards/missing", () =>
      json({ code: "NOT_FOUND", error: "Card not found" }, 404)
    );

    const result = await teak("--json", "cards", "get", "missing");

    expect(result.code).toBe(EXIT.notFound);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Card not found: missing",
        next: 'Find a card\'s id with: teak search "<words>" (or teak trash for cards in Trash)',
        reason: "not_found",
        status: 404,
      },
    });
  });

  test("a rejected API key exits with the auth code", async () => {
    routes.set("GET /v1/tags", () =>
      json({ code: "INVALID_API_KEY", error: "Invalid API key" }, 401)
    );

    const result = await teak("tags", "list");

    expect(result.code).toBe(EXIT.auth);
    expect(result.stderr).toContain("Invalid API key");
  });

  test("rate limiting exits with the rate-limited code", async () => {
    routes.set("GET /v1/cards", () =>
      json({ code: "RATE_LIMITED", error: "Slow down" }, 429)
    );

    const result = await teak("cards", "list");

    expect(result.code).toBe(EXIT.rateLimited);
    expect(result.stderr).toContain("Slow down");
  });
});

describe("teak batch and fallback behavior", () => {
  test("add --url leaves stdin to the shell loop that runs it", async () => {
    routes.set("POST /v1/cards", () =>
      json({ appUrl: "https://app/", cardId: "card_l", status: "created" })
    );
    const result = await teakWithStdin(
      "https://example.com/next-line\n",
      true,
      "add",
      "--url",
      "https://example.com/first"
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      source: "cli",
      url: "https://example.com/first",
    });
  });

  test("piped text that names a file is saved as text, not uploaded", async () => {
    const secret = join(workDirectory, "private-notes.txt");
    writeFileSync(secret, "do not upload");
    routes.set("POST /v1/cards", () =>
      json({ appUrl: "https://app/", cardId: "card_t", status: "created" })
    );
    const result = await teakWithStdin(secret, false, "add");
    expect(result.code).toBe(0);
    expect(requests.map((r) => r.path)).toEqual(["/v1/cards"]);
    expect(JSON.parse(requests[0]?.body ?? "{}").content).toBe(secret);
  });

  test("a link followed by words is a note, not a malformed url", async () => {
    routes.set("POST /v1/cards", () =>
      json({ appUrl: "https://app/", cardId: "card_n", status: "created" })
    );
    await teak("add", "https://example.com is a great site");
    const body = JSON.parse(requests[0]?.body ?? "{}");
    expect(body.content).toBe("https://example.com is a great site");
    expect(body).not.toHaveProperty("url");

    requests.length = 0;
    await teakWithStdin("https://example.com/piped\n", false, "add");
    expect(JSON.parse(requests[0]?.body ?? "{}").url).toBe(
      "https://example.com/piped"
    );
  });

  test("add and bulk send an idempotency key, new for each run", async () => {
    routes.set("POST /v1/cards", () =>
      json({ appUrl: "https://app/", cardId: "card_i", status: "created" })
    );
    routes.set("POST /v1/cards/bulk", () =>
      json({
        failedIds: [],
        results: [],
        summary: { failed: 0, succeeded: 0, total: 0 },
      })
    );
    await teak("add", "first");
    await teak("add", "first");
    await teakWithStdin('[{"content":"x"}]', false, "cards", "bulk", "create");
    const keys = requests.map((r) => r.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(keys.every((key) => key?.startsWith("teak-cli-"))).toBe(true);
    expect(new Set(keys).size).toBe(3);
  });

  test("rm tries every id and reports which ones failed", async () => {
    routes.set(
      "POST /v1/cards/bulk",
      bulkAnswers({ bogus: ["NOT_FOUND", "Card not found"] })
    );

    const result = await teak("rm", "card_a", "bogus", "card_b");

    expect(result.code).toBe(EXIT.notFound);
    expect(result.stdout).toContain("Moved card_a to Trash");
    expect(result.stdout).toContain("Moved card_b to Trash");
    expect(result.stdout).not.toContain("Moved bogus");
    expect(result.stderr).toContain("bogus: Card not found");
  });

  test("cards thumbnail uploads an image and applies it", async () => {
    const image = join(workDirectory, "cover.png");
    writeFileSync(image, new Uint8Array([137, 80, 78, 71, 1, 2, 3]));
    routes.set("POST /v1/cards/card_a/thumbnail/upload", () =>
      json({
        expiresIn: 600,
        fileKey: "pending/cover",
        maxFileSize: 20 * 1024 * 1024,
        method: "PUT",
        uploadUrl: new URL("/__upload/v1/pending", server.url).toString(),
      })
    );
    routes.set("PUT /__upload/v1/pending", () => new Response(null));
    routes.set("PUT /v1/cards/card_a/thumbnail", () =>
      json(card("card_a", { thumbnailOverridden: true, type: "link" }))
    );

    const result = await teak("cards", "thumbnail", "card_a", image);

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("Replaced the image of card_a");
    expect(
      requests.map((request) => `${request.method} ${request.path}`)
    ).toEqual([
      "POST /v1/cards/card_a/thumbnail/upload",
      "PUT /__upload/v1/pending",
      "PUT /v1/cards/card_a/thumbnail",
    ]);
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      fileSize: 7,
      mimeType: "image/png",
    });
    expect(JSON.parse(requests[2]?.body ?? "")).toEqual({
      fileKey: "pending/cover",
    });
  });

  test("cards thumbnail refuses an SVG before uploading", async () => {
    const image = join(workDirectory, "logo.svg");
    writeFileSync(image, "<svg/>");
    const result = await teak("cards", "thumbnail", "card_a", image);
    expect(result.code).toBe(EXIT.usage);
    expect(result.stderr).toContain(
      "Use a JPEG, PNG, WebP, GIF or AVIF image."
    );
    expect(requests).toHaveLength(0);
  });

  test("open prints the link and exits cleanly when no browser can start", async () => {
    routes.set("GET /v1/cards/card_a", () => json(card("card_a")));

    // A PATH holding only an empty directory means xdg-open (or open) can't
    // be found. An empty PATH isn't enough: Bun then searches the default
    // system path, where CI runners have xdg-open.
    const emptyPath = mkdtempSync(join(tmpdir(), "teak-cli-no-browser-"));
    const result = await teakWithEnv({ PATH: emptyPath }, "open", "card_a");
    rmSync(emptyPath, { force: true, recursive: true });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("https://teakvault.com/app/?card=card_a");
    expect(result.stderr).toContain("Couldn't open a browser");
    expect(result.stderr).not.toContain("ENOENT");
  });

  test("bulk create accepts an {items} file and lists each result", async () => {
    routes.set("POST /v1/cards/bulk", () =>
      json({
        operation: "create",
        results: [
          { cardId: "card_new", index: 0, status: "success" },
          { cardId: "card_old", index: 2, resaved: true, status: "success" },
          {
            code: "INVALID_INPUT",
            error: "Each create item must include `content` or `url`",
            index: 1,
            status: "error",
          },
        ],
        summary: { failed: 1, succeeded: 1, total: 2 },
      })
    );
    const input = join(workDirectory, "bulk-items.json");
    writeFileSync(input, JSON.stringify({ items: [{ content: "a" }, {}] }));

    const result = await teak("cards", "bulk", "create", "--file", input);

    expect(result.code).toBe(EXIT.api);
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      items: [{ content: "a" }, {}],
      operation: "create",
    });
    // What worked on stdout; what failed, and the count, on stderr.
    expect(result.stdout).toBe(
      "[0] card_new\n[2] card_old (already in Teak, moved to the top)\n"
    );
    expect(result.stderr).toBe(
      "[1] INVALID_INPUT: Each create item must include `content` or `url`\n1 of 2 items done; 1 failed.\n"
    );
  });

  test("bulk leaves a card id that isn't found out of the retry and says how to find it", async () => {
    routes.set(
      "POST /v1/cards/bulk",
      bulkAnswers({
        busy: ["INTERNAL_ERROR", "Failed to archive card"],
        nope: ["NOT_FOUND", "Card not found"],
      })
    );
    const input = join(workDirectory, "bulk-archive.json");
    writeFileSync(
      input,
      JSON.stringify([
        { cardId: "card_a" },
        { cardId: "nope" },
        { cardId: "busy" },
      ])
    );

    const result = await teak("cards", "bulk", "archive", "--file", input);

    expect(result.code).toBe(EXIT.api);
    expect(result.stdout).toBe("[0] card_a\n");
    expect(result.stderr).toBe(
      [
        "[1] NOT_FOUND: Card not found",
        "[2] INTERNAL_ERROR: Failed to archive card",
        "1 of 3 items done; 2 failed.",
        "Retry just the failed cards (busy) with their items in a new file.",
        `Find a card's id with: teak search "<words>" (or teak trash for cards in Trash)`,
        "",
      ].join("\n")
    );
  });

  test("bulk keeps a card whose folder isn't found in the retry", async () => {
    routes.set("POST /v1/cards/bulk", () =>
      json({
        failedIds: ["card_a"],
        operation: "addToFolder",
        results: [
          {
            code: "NOT_FOUND",
            error: "Folder not found",
            index: 0,
            status: "error",
          },
        ],
        summary: { failed: 1, succeeded: 0, total: 1 },
      })
    );
    const input = join(workDirectory, "bulk-folder.json");
    writeFileSync(
      input,
      JSON.stringify([{ cardId: "card_a", folderId: "gone" }])
    );

    const result = await teak("cards", "bulk", "addToFolder", "--file", input);

    expect(result.stderr).toContain(
      "Retry just the failed cards (card_a) with their items in a new file."
    );
    expect(result.stderr).not.toContain("Find a card's id with:");
  });

  test("bulk with only missing card ids offers no retry", async () => {
    routes.set(
      "POST /v1/cards/bulk",
      bulkAnswers({ nope: ["NOT_FOUND", "Card not found"] })
    );
    const input = join(workDirectory, "bulk-missing.json");
    writeFileSync(input, JSON.stringify([{ cardId: "nope" }]));

    const result = await teak("cards", "bulk", "delete", "--file", input);

    expect(result.stderr).not.toContain("Retry");
    expect(result.stderr).toContain("Find a card's id with:");
  });
});

describe("teak design rules", () => {
  test("an unknown option with --json is one JSON line on stderr, exit 2", async () => {
    const result = await teak("--json", "ls", "--zzz", "red");
    expect(result.code).toBe(EXIT.usage);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: "USAGE",
        message: "Unrecognized flag: --zzz in command teak ls",
        next: "See the options with: teak ls --help",
        reason: "invalid_usage",
      },
    });
  });

  test("a missing argument or unknown command names the help to read next", async () => {
    const missing = await teak("tags", "rename");
    expect(missing.code).toBe(EXIT.usage);
    expect(missing.stderr).toBe(
      "Missing required argument: from\nSee the options with: teak tags rename --help\n"
    );
    const afterGlobal = await teak("--fields", "id", "folders", "get");
    expect(afterGlobal.stderr).toContain(
      "See the options with: teak folders get --help"
    );
    const unknown = await teak("cards", "bogus");
    expect(unknown.stderr).toBe(
      'Unknown subcommand "bogus" for "teak cards"\nSee the options with: teak cards --help\n'
    );
    expect((await teak("bogus")).stderr).toContain(
      "See the commands and options with: teak --help"
    );
    expect((await teak("cards", "--", "get")).stderr).toBe(
      'Unexpected positional argument: "get"\nSee the options with: teak cards --help\n'
    );
    expect(
      (await teak("cards", "pins", "--tag", "x", "order")).stderr
    ).toContain("See the options with: teak cards pins order --help");
    const group = await teak("cards");
    expect(group.code).toBe(EXIT.usage);
    expect(group.stderr).toContain("teak cards list");
    expect(group.stderr).not.toContain("(outputHelp)");
    expect(group.stderr).not.toContain("See the options with");
    expect(requests).toHaveLength(0);
  });

  test("--fields keeps only those keys, and needs --json", async () => {
    routes.set("GET /v1/cards", () =>
      json({
        items: [card("card_a", { url: "https://example.com" })],
        pageInfo: { hasMore: false, nextCursor: null },
      })
    );
    const result = await teak("--json", "--fields", "id,url", "ls");
    expect(JSON.parse(result.stdout)).toEqual({
      items: [{ id: "card_a", url: "https://example.com" }],
      pageInfo: { hasMore: false, nextCursor: null },
    });
    requests.length = 0;
    const refused = await teak("--fields", "id", "ls");
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.stderr).toContain("--fields works with --json");
    expect(requests).toHaveLength(0);
  });

  test("tags --dry-run counts the cards and changes nothing", async () => {
    routes.set("GET /v1/tags", () =>
      json({ items: [{ count: 12, name: "Design" }] })
    );
    const rename = await teak("tags", "rename", "design", "ux", "--dry-run");
    expect(rename.stdout.trim()).toBe(
      'Would rename "design" to "ux" on 12 cards in your library, and on any in Archive and Trash. Nothing changed.'
    );
    const remove = await teak(
      "--json",
      "tags",
      "delete",
      "design",
      "--dry-run"
    );
    expect(JSON.parse(remove.stdout)).toEqual({
      dryRun: true,
      from: "design",
      kind: "delete",
      libraryCards: 12,
    });
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  test("bulk --dry-run checks the input and sends nothing", async () => {
    const input = join(workDirectory, "bulk-dry.json");
    writeFileSync(
      input,
      JSON.stringify([
        { cardId: "a", isFavorited: true },
        { cardId: "b", isFavorited: false },
      ])
    );
    const result = await teak(
      "cards",
      "bulk",
      "favorite",
      "--file",
      input,
      "--dry-run"
    );
    expect(result.stdout.trim()).toBe(
      "Would run favorite on 2 items; each has the fields it needs. Nothing changed."
    );
    expect(requests).toHaveLength(0);
    const bad = join(workDirectory, "bulk-dry-bad.json");
    writeFileSync(bad, JSON.stringify([{ cardId: "a" }, null]));
    const refused = await teak(
      "cards",
      "bulk",
      "favorite",
      "--file",
      bad,
      "--dry-run"
    );
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toBe(
      "[0] INVALID_INPUT: Each favorite item must include `isFavorited` as a boolean\n[1] INVALID_INPUT: Each bulk item must be an object\n2 of 2 items would fail. Nothing changed.\n"
    );
    expect(requests).toHaveLength(0);
  });

  test("--timeout also cuts off a status read that is still going", async () => {
    let calls = 0;
    routes.set("GET /v1/tags/operations/op_2", async () => {
      calls += 1;
      if (calls > 1) {
        await Bun.sleep(5000);
      }
      return json({
        changed: 1,
        from: "a",
        id: "op_2",
        kind: "delete",
        status: "running",
        to: null,
        total: 9,
        updatedAt: Date.now(),
      });
    });
    const started = Date.now();
    const result = await teak(
      "tags",
      "status",
      "op_2",
      "--wait",
      "--timeout",
      "1s"
    );
    expect(result.code).toBe(EXIT.api);
    expect(result.stderr).toContain("Stopped waiting after 1s.");
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test("a partly failed batch counts the failures and prints the retry", async () => {
    routes.set(
      "POST /v1/cards/bulk",
      bulkAnswers({ busy: ["INTERNAL_ERROR", "Failed to restore card"] })
    );
    const result = await teak("restore", "card_a", "busy");
    expect(result.stdout.trim()).toBe("Restored card_a");
    expect(result.stderr.trim().split("\n")).toEqual([
      "busy: Failed to restore card",
      "1 of 2 cards done; 1 failed.",
      "Retry the failed ones: teak restore busy",
    ]);
  });

  test("an id that isn't found isn't retried; the batch says how to find ids", async () => {
    routes.set(
      "POST /v1/cards/bulk",
      bulkAnswers({
        busy: ["INTERNAL_ERROR", "Failed to archive card"],
        nope: ["NOT_FOUND", "Card not found"],
      })
    );
    const mixed = await teak("archive", "card_a", "nope", "busy");
    expect(mixed.code).toBe(EXIT.notFound);
    const lines = mixed.stderr.trim().split("\n");
    expect(lines.slice(0, 4)).toEqual([
      "nope: Card not found",
      "busy: Failed to archive card",
      "1 of 3 cards done; 2 failed.",
      "Retry the failed ones: teak archive busy",
    ]);
    expect(lines[4]).toStartWith("Find a card's id with: teak search");
    expect(lines).toHaveLength(5);
    const missing = await teak("rm", "nope");
    expect(missing.stderr).not.toContain("Retry");
    expect(missing.stderr).toContain("Find a card's id with");
  });

  test("a bulk route that answers 404 as a whole is retried, not called a missing card", async () => {
    routes.set("POST /v1/cards/bulk", () =>
      json({ code: "NOT_FOUND", error: "No such route" }, 404)
    );
    const result = await teak("archive", "card_a");
    expect(result.stderr).toContain(
      "Retry the failed ones: teak archive card_a"
    );
    expect(result.stderr).not.toContain("Find a card's id with");
  });

  test("a 404 on a one-card-at-a-time batch stays retryable", async () => {
    const result = await teak("refresh", "card_a");
    expect(result.stderr).toContain(
      "Retry the failed ones: teak refresh card_a"
    );
    expect(result.stderr).not.toContain("Find a card's id with");
  });

  test("a retry keeps an explicit --api-url and asks for the key again", async () => {
    routes.set(
      "POST /v1/cards/bulk",
      bulkAnswers({ gone: ["INTERNAL_ERROR", "Failed to restore card"] })
    );
    const url = server.url.toString();
    const result = await teakWithEnv(
      { TEAK_API_URL: "" },
      "--api-url",
      url,
      "--api-key",
      API_KEY,
      "restore",
      "gone"
    );
    const retry = result.stderr.trim().split("\n").at(-1) ?? "";
    expect(retry).toBe(
      `Retry the failed ones: teak --api-url ${url} --api-key '<API_KEY>' restore gone`
    );
    expect(result.stderr).not.toContain(API_KEY);
  });
});

describe("teak CLI guidelines", () => {
  const ESC = String.fromCharCode(27);
  const BEL = String.fromCharCode(7);
  const hostile = `Title ${ESC}]0;owned${BEL}${ESC}[31mred${ESC}[0m end`;

  test("saved text can't send escape sequences to the terminal; JSON keeps it escaped", async () => {
    routes.set("GET /v1/cards/card_x", () =>
      json(card("card_x", { content: hostile, notes: hostile }))
    );
    routes.set("GET /v1/cards", () =>
      json({
        items: [card("card_x", { content: hostile })],
        pageInfo: { hasMore: false, nextCursor: null },
      })
    );
    const detail = await teak("cards", "get", "card_x");
    expect(detail.code).toBe(0);
    expect(detail.stdout).not.toContain(ESC);
    expect(detail.stdout).not.toContain(BEL);
    expect(detail.stdout).toContain("Title ]0;owned[31mred[0m end");
    const listing = await teak("ls");
    expect(listing.stdout).not.toContain(ESC);
    const asJson = await teak("--json", "cards", "get", "card_x");
    expect(asJson.stdout).toContain("\\u001b]0;owned");
    expect(JSON.parse(asJson.stdout).content).toBe(hostile);
  });

  test("a server's message can't send escape sequences either", async () => {
    routes.set("GET /v1/cards/card_x", () =>
      json({ code: "NOT_FOUND", error: `Gone ${ESC}[2J` }, 404)
    );
    const result = await teak("cards", "get", "card_x");
    expect(result.code).toBe(EXIT.notFound);
    expect(result.stderr).not.toContain(ESC);
    expect(result.stderr).toContain("Gone [2J");
  });

  test("folders delete and highlights delete need --yes when no one can answer", async () => {
    const folder = await teak("--json", "folders", "delete", "Reading");
    expect(folder.code).toBe(EXIT.usage);
    expect(folder.stdout).toBe("");
    expect(JSON.parse(folder.stderr).error).toMatchObject({
      code: "USAGE",
      message: "Deleting a folder can't be undone; add --yes to confirm",
      reason: "confirmation_required",
    });
    const highlight = await teak("highlights", "delete", "h_1");
    expect(highlight.code).toBe(EXIT.usage);
    expect(highlight.stderr).toContain(
      "Deleting a highlight can't be undone; add --yes to confirm"
    );
    expect(requests).toHaveLength(0);
  });

  test("an unknown --fields name on a read is a usage error that lists the fields", async () => {
    routes.set("GET /v1/cards/card_a", () => json(card("card_a")));
    const result = await teak(
      "--json",
      "--fields",
      "id,idd",
      "cards",
      "get",
      "card_a"
    );
    expect(result.code).toBe(EXIT.usage);
    expect(result.stdout).toBe("");
    const { error } = JSON.parse(result.stderr);
    expect(error.reason).toBe("invalid_usage");
    expect(error.message).toStartWith('unknown field "idd"; fields here: ');
    expect(error.message).toContain("content");
  });

  test("an unknown --fields name after a change prints the result and warns", async () => {
    routes.set("PATCH /v1/cards/card_a/favorite", () =>
      json(card("card_a", { isFavorited: true }))
    );
    const result = await teak("--json", "--fields", "id,nope", "fav", "card_a");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ id: "card_a" });
    const { warning } = JSON.parse(result.stderr);
    expect(warning.reason).toBe("unknown_fields");
    expect(warning.unknownFields).toEqual(["nope"]);
    expect(warning.message).toContain("The change was made.");
  });

  test("every bad value is reported at once, before any request", async () => {
    const result = await teak(
      "--json",
      "ls",
      "--limit",
      "zero",
      "--type",
      "spaceship"
    );
    expect(result.code).toBe(EXIT.usage);
    const { error } = JSON.parse(result.stderr);
    expect(error.reason).toBe("invalid_usage");
    expect(error.problems).toHaveLength(2);
    expect(error.problems[0]).toStartWith(
      'Invalid value for flag --type: "spaceship". type must be one of:'
    );
    expect(error.problems[1]).toBe(
      'Invalid value for flag --limit: "zero". limit must be a whole number of 1 or more'
    );
    expect(requests).toHaveLength(0);
    const text = await teak("ls", "--limit", "zero", "--type", "spaceship");
    expect(text.stderr).toContain("limit must be a whole number of 1 or more");
    const fraction = await teak("ls", "--limit", "1.5");
    expect(fraction.code).toBe(EXIT.usage);
    expect(fraction.stderr).toContain(
      'Invalid value for flag --limit: "1.5". limit must be a whole number of 1 or more'
    );
    expect(text.stderr).toContain("type must be one of");
  });

  test("errors carry a reason a script can branch on", async () => {
    const missing = await teak("--json", "cards", "get");
    expect(missing.code).toBe(EXIT.usage);
    expect(JSON.parse(missing.stderr).error.reason).toBe("missing_input");
    routes.set("GET /v1/me", () =>
      json({ code: "INVALID_API_KEY", error: "Invalid API key" }, 401)
    );
    const auth = await teak("--json", "whoami");
    expect(JSON.parse(auth.stderr).error.reason).toBe("login_required");
  });

  test("--tag repeats to match any of several tags", async () => {
    routes.set("GET /v1/cards", () =>
      json({
        items: [card("card_a")],
        pageInfo: { hasMore: false, nextCursor: null },
        searchMode: "keyword",
      })
    );
    // Tags joined into the search aren't text meaning search could miss.
    const tagsOnly = await teak("ls", "--tag", "a", "--tag", "b");
    expect(tagsOnly.stderr).not.toContain("mode: keyword");
    const typed = await teak("ls", "-q", "cozy", "--tag", "a", "--tag", "b");
    expect(typed.stderr).toContain("mode: keyword");
    await teak("ls", "--tag", "design");
    expect(
      new URL(`http://x${requests.at(-1)?.path}`).searchParams.get("tag")
    ).toBe("design");
    await teak("ls", "-q", "fonts", "--tag", "design", "--tag", "web type");
    const params = new URL(`http://x${requests.at(-1)?.path}`).searchParams;
    expect(params.get("tag")).toBeNull();
    expect(params.get("q")).toBe('(fonts) (tag:design OR tag:"web type")');
    await teak("search", "alpha OR beta", "--tag", "red", "--tag", "blue");
    expect(
      new URL(`http://x${requests.at(-1)?.path}`).searchParams.get("q")
    ).toBe("(alpha OR beta) (tag:red OR tag:blue)");
  });

  test("download -o - writes the file to stdout, and -o json is refused", async () => {
    routes.set("GET /v1/cards/card_f", () =>
      json(
        card("card_f", {
          fileName: "poster.png",
          fileUrl: `${server.url}files/poster.png`,
        })
      )
    );
    routes.set("GET /files/poster.png", () => new Response("png-bytes"));
    const piped = await teak("download", "card_f", "-o", "-");
    expect(piped.code).toBe(0);
    expect(piped.stdout).toBe("png-bytes");
    expect(existsSync(join(workDirectory, "-"))).toBe(false);
    requests.length = 0;
    const withJson = await teak("--json", "download", "card_f", "-o", "-");
    expect(withJson.code).toBe(EXIT.usage);
    const named = await teak("download", "card_f", "-o", "json");
    expect(named.code).toBe(EXIT.usage);
    expect(named.stderr).toContain("add --json");
    expect(requests).toHaveLength(0);
  });

  test('a file named "-" saves as ./-, never to stdout', async () => {
    routes.set("GET /v1/cards/card_d", () =>
      json(
        card("card_d", {
          fileName: "-",
          fileUrl: `${server.url}files/dash`,
        })
      )
    );
    routes.set("GET /files/dash", () => new Response("dash-bytes"));
    const target = join(workDirectory, "-");
    rmSync(target, { force: true });
    const result = await teak("--json", "download", "card_d");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ path: "./-" });
    expect(readFileSync(target, "utf8")).toBe("dash-bytes");
    rmSync(target, { force: true });
  });

  test("a saved file appears whole, with no partial file left beside it", async () => {
    routes.set("GET /v1/cards/card_f", () =>
      json(
        card("card_f", {
          fileName: "atomic.txt",
          fileUrl: `${server.url}files/atomic.txt`,
        })
      )
    );
    let body = "first";
    routes.set("GET /files/atomic.txt", () => new Response(body));
    const target = join(workDirectory, "atomic.txt");
    rmSync(target, { force: true });
    expect((await teak("download", "card_f")).code).toBe(0);
    body = "second";
    expect((await teak("download", "card_f")).code).toBe(EXIT.usage);
    expect(readFileSync(target, "utf8")).toBe("first");
    expect((await teak("download", "card_f", "--force")).code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("second");
    const { readdirSync } = await import("node:fs");
    expect(
      readdirSync(workDirectory).filter((name) => name.endsWith(".part"))
    ).toEqual([]);
  });

  test("--api-key - reads the key from stdin", async () => {
    routes.set("GET /v1/me", () =>
      json({
        data: {
          id: "u",
          email: "me@example.org",
          plan: "pro",
          cardCount: 1,
          cardLimit: null,
          settingsUrl: "https://app/settings",
        },
      })
    );
    const result = await teakWithStdin(
      "teak_from_stdin\n",
      false,
      "--api-key",
      "-",
      "whoami"
    );
    expect(result.code).toBe(0);
    expect(requests.at(-1)?.auth).toBe("Bearer teak_from_stdin");
    const empty = await teakWithStdin("", false, "--api-key", "-", "whoami");
    expect(empty.code).toBe(EXIT.usage);
    expect(empty.stderr).toContain("read no key");
  });

  test("Ctrl+C during a wait says the job keeps going, and exits 130", async () => {
    const job = { createdAt: 1, id: "exp_1", status: "running" };
    routes.set("POST /v1/exports", () => json({ job }, 202));
    routes.set("GET /v1/exports/latest", () =>
      json({ canStartNew: false, job, nextAvailableAt: null })
    );
    const child = spawn(
      [
        process.execPath,
        "run",
        join(import.meta.dir, "index.ts"),
        "export",
        "--wait",
      ],
      {
        cwd: workDirectory,
        env: {
          ...env,
          TEAK_API_KEY: API_KEY,
          TEAK_API_URL: server.url.toString(),
          XDG_CONFIG_HOME: configHome,
        },
        stderr: "pipe",
        stdout: "pipe",
        timeout: 15_000,
      }
    );
    const deadline = Date.now() + 10_000;
    while (
      !requests.some((request) => request.path === "/v1/exports/latest") &&
      Date.now() < deadline
    ) {
      await Bun.sleep(50);
    }
    child.kill("SIGINT");
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code).toBe(130);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "Stopped.\nThe export keeps going on Teak. Check on it with: teak export status\n"
    );
  });
});
