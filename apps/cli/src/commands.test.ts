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
import { it, runTest } from "@teak/effect-test";
import { env, serve, spawn } from "bun";
import { Effect } from "effect";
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
  fetch(request) {
    return Effect.runPromise(
      Effect.gen(function* () {
        const url = new URL(request.url);
        requests.push({
          auth: request.headers.get("authorization"),
          body: yield* Effect.promise(() => request.clone().text()),
          idempotencyKey: request.headers.get("idempotency-key"),
          method: request.method,
          path: `${url.pathname}${url.search}`,
        });
        const route = routes.get(`${request.method} ${url.pathname}`);
        return route
          ? yield* Effect.promise(async () => route(request, url))
          : json({ code: "NOT_FOUND", error: "No such route" }, 404);
      })
    );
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

const teakWithEnv = Effect.fnUntraced(function* (
  extraEnv: Record<string, string>,
  ...args: string[]
) {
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
  const [code, stdout, stderr] = yield* Effect.all(
    [
      Effect.promise(() => child.exited),
      Effect.promise(() => new Response(child.stdout).text()),
      Effect.promise(() => new Response(child.stderr).text()),
    ],
    { concurrency: "unbounded" }
  );
  return { code, stderr, stdout };
});
const teak = (...args: string[]) => teakWithEnv({}, ...args);

const teakWithStdin = Effect.fnUntraced(function* (
  input: string,
  keepOpen: boolean,
  ...args: string[]
) {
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
  const [code, stdout, stderr] = yield* Effect.all(
    [
      Effect.promise(() => child.exited),
      Effect.promise(() => new Response(child.stdout).text()),
      Effect.promise(() => new Response(child.stderr).text()),
    ],
    { concurrency: "unbounded" }
  );
  if (keepOpen) {
    child.stdin.end();
  }
  return { code, stderr, stdout };
});

describe("teak cards", () => {
  it.live("lists cards one per line and reports the next cursor", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards", () =>
        json({
          items: [card("card_a", { tags: ["design"] }), card("card_b")],
          pageInfo: { hasMore: true, nextCursor: "cursor_2" },
        })
      );

      const result = yield* teak("cards", "list");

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
    })
  );

  it.live("sends date words with the time zone, for the API to read", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards", () =>
        json({ items: [], pageInfo: { hasMore: false, nextCursor: null } })
      );
      const zone = ["--time-zone", "Asia/Kolkata"];
      yield* teak("ls", "--date", "last week", ...zone);
      yield* teakWithEnv({ TZ: "Europe/Paris" }, "search", "figma last week");
      yield* teak("ls");

      const sent = requests.map(
        ({ path }) => new URL(path, "https://api.test").searchParams
      );
      expect(sent[0]?.get("date")).toBe("last week");
      expect(sent[0]?.get("timeZone")).toBe("Asia/Kolkata");
      expect(sent[1]?.get("q")).toBe("figma last week");
      expect(sent[1]?.get("timeZone")).toBe("Europe/Paris");
      expect(sent[2]?.has("timeZone")).toBe(false);
    })
  );

  it.live("offers the API's spelling when a search finds nothing", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards", () =>
        json({
          didYouMean: "kestrel",
          items: [],
          pageInfo: { hasMore: false, nextCursor: null },
        })
      );
      const result = yield* teak("search", "kestral");
      expect(result.stderr).toContain("Did you mean: kestrel");
      const all = yield* teak("search", "kestral", "--all");
      expect(all.stderr).toContain("Did you mean: kestrel");
    })
  );
});

const noContent = () => new Response(null, { status: 204 });
/**
 * POST /v1/cards/bulk answering each item by its card id: a success, or the
 * code and message given for that id.
 */
const bulkAnswers =
  (failures: Record<string, [code: string, error: string]> = {}): Route =>
  (request) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { items, operation } = (yield* Effect.promise(() =>
          request.json()
        )) as {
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
      })
    );

describe("teak parity commands", () => {
  test.each([
    ["--limit", "10abc"],
    ["--limit", "2.5"],
  ])("rejects %s %s before sending a request", (flag, value) =>
    runTest(
      Effect.gen(function* () {
        const result = yield* teak("ls", flag, value);
        expect(result.code).toBe(EXIT.usage);
        expect(requests).toHaveLength(0);
      })
    )
  );

  it.live(
    "search sends operators in q, and an unquoted exclusion says how to pass it",
    () =>
      Effect.gen(function* () {
        routes.set("GET /v1/cards", () =>
          json({ items: [], pageInfo: { hasMore: false, nextCursor: null } })
        );
        expect((yield* teak("search", "design -tag:old OR x")).code).toBe(0);
        expect((yield* teak("search", "--", "-tag:old")).code).toBe(0);
        expect(
          requests.map((request) =>
            new URLSearchParams(request.path.split("?")[1]).get("q")
          )
        ).toEqual(["design -tag:old OR x", "-tag:old"]);

        const unquoted = yield* teak("search", "-tag:old");
        expect(unquoted.code).toBe(EXIT.usage);
        expect(unquoted.stderr).toContain(
          "Unrecognized flag: -tag:old in command teak search"
        );
        expect(unquoted.stderr).toContain('teak search "design -tag:old"');
        expect(unquoted.stderr).toContain("teak search -- -tag:old");
        const other = yield* teak("ls", "-bogus");
        expect(other.code).toBe(EXIT.usage);
        expect(other.stderr).toContain(
          "Unrecognized flag: -b in command teak ls"
        );
        expect(other.stderr).not.toContain("leave something out");
        expect((yield* teak("cards", "search", "-tag:old")).stderr).toContain(
          "teak search -- -tag:old"
        );
        expect(requests).toHaveLength(2);
        // Five CLI processes: past Bun's 5 s default when CI runs other suites alongside.
      }),
    20_000
  );

  it.live("permanent delete needs --yes when there is no terminal to ask", () =>
    Effect.gen(function* () {
      routes.set("POST /v1/cards/bulk", bulkAnswers());
      routes.set("DELETE /v1/cards/card_a", noContent);
      const refused = yield* teak("rm", "card_a", "--permanent");
      expect(refused.code).toBe(EXIT.usage);
      expect(requests).toHaveLength(0);
      const deleted = yield* teak("rm", "card_a", "--permanent", "--yes");
      expect(deleted.code).toBe(0);
      expect(requests.at(-1)?.path).toBe("/v1/cards/card_a?permanent=true");
    })
  );

  it.live(
    "permanent delete moves the cards to Trash, then deletes each forever",
    () =>
      Effect.gen(function* () {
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
        const deleted = yield* teak("rm", "card_a", "--permanent", "--yes");
        expect(deleted.code).toBe(0);
        expect(deleted.stdout).toContain("Deleted card_a forever");
        expect(requests.map((request) => request.path)).toEqual([
          "/v1/cards/bulk",
          "/v1/cards/card_a?permanent=true",
        ]);
      })
  );

  it.live("tags rm removes own and AI tags in any capitalization", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards/card_a", () =>
        json(
          card("card_a", { tags: ["keep", "drop"], aiTags: ["Design", "Web"] })
        )
      );
      routes.set("PATCH /v1/cards/card_a", () =>
        json(card("card_a", { tags: ["keep"], aiTags: ["Web"] }))
      );
      const result = yield* teak("tags", "rm", "card_a", "DROP", "design");
      expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
        tags: ["keep"],
        removeAiTags: ["Design"],
      });
      expect(result.stdout).toContain("ai tags: Web");
    })
  );

  it.live(
    "tags add keeps the case typed and skips tags the card has in any case",
    () =>
      Effect.gen(function* () {
        routes.set("GET /v1/cards/card_a", () =>
          json(card("card_a", { tags: ["Design"] }))
        );
        routes.set("PATCH /v1/cards/card_a", () =>
          json(card("card_a", { tags: ["Design", "GraphQL"] }))
        );
        const result = yield* teak(
          "tags",
          "add",
          "card_a",
          "GraphQL",
          "design"
        );
        expect(result.code).toBe(0);
        expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
          tags: ["Design", "GraphQL"],
        });
      })
  );

  it.live(
    "add --file with no file there is a usage error, not a text card",
    () =>
      Effect.gen(function* () {
        routes.set("POST /v1/cards", () => json({ status: "created" }));
        const missing = join(workDirectory, "typo.png");

        const result = yield* teak("add", "caption", "--file", missing);

        expect(result.code).toBe(EXIT.usage);
        expect(result.stderr).toContain(`no file at ${missing}`);
        expect(requests).toHaveLength(0);
      })
  );

  it.live("update adds and removes palette colors as hex codes", () =>
    Effect.gen(function* () {
      routes.set("PATCH /v1/cards/card_a", () =>
        json(card("card_a", { type: "palette", colors: [{ hex: "#4ECDC4" }] }))
      );
      const result = yield* teak(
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
    })
  );

  it.live("tags rename --wait polls until every card has changed", () =>
    Effect.gen(function* () {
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
      const result = yield* teak(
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

      const started = yield* teak("tags", "rename", "Design", "Design Systems");
      expect(started.stdout).toContain("Check with: teak tags status op_1");
    })
  );

  it.live(
    "tags status --wait stops on a change that stopped making progress",
    () =>
      Effect.gen(function* () {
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
        const result = yield* teak("tags", "status", "op_3", "--wait");
        expect(result.code).toBe(EXIT.api);
        expect(result.stdout.trim()).toBe(
          'Couldn\'t finish deleting "old". 4 of 10 cards changed.'
        );
      })
  );

  it.live(
    "tags delete needs --yes without a terminal, and a running change is refused",
    () =>
      Effect.gen(function* () {
        const unconfirmed = yield* teak("tags", "delete", "old");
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
        const refused = yield* teak("tags", "delete", "old", "--yes");
        expect(refused.code).toBe(EXIT.api);
        expect(refused.stderr).toContain("Another tag change is still running");
        expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ tag: "old" });
      })
  );

  it.live("download refuses a file link that isn't a web address", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards/card_f", () =>
        json(
          card("card_f", { fileName: "secrets", fileUrl: "file:///etc/hosts" })
        )
      );
      const result = yield* teak("download", "card_f");
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("isn't a web address");
      expect(existsSync(join(workDirectory, "secrets"))).toBe(false);
    })
  );

  it.live("export waits for the ZIP and saves it", () =>
    Effect.gen(function* () {
      let polls = 0;
      const job = (status: string) => ({
        id: "exp_1",
        status,
        cardCount: status === "ready" ? 3 : null,
        createdAt: Date.UTC(2026, 9, 10),
        downloadUrl:
          status === "ready" ? `${server.url}files/export.zip` : null,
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
      const result = yield* teak("export", "-o", "backup.zip");
      expect(result.code).toBe(0);
      expect(readFileSync(join(workDirectory, "backup.zip"), "utf8")).toBe(
        "zip-bytes"
      );
    })
  );

  it.live("export -o refuses an existing file before starting an export", () =>
    Effect.gen(function* () {
      writeFileSync(join(workDirectory, "existing.zip"), "old backup");
      const result = yield* teak("export", "-o", "existing.zip");
      expect(result.code).toBe(EXIT.usage);
      expect(result.stderr).toContain("--force");
      expect(requests).toHaveLength(0);
      expect(readFileSync(join(workDirectory, "existing.zip"), "utf8")).toBe(
        "old backup"
      );
    })
  );

  it.live(
    "an export that fails while waiting exits with the API error code",
    () =>
      Effect.gen(function* () {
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
        const result = yield* teak("export", "-o", "failed.zip");
        expect(result.code).toBe(EXIT.api);
        expect(existsSync(join(workDirectory, "failed.zip"))).toBe(false);
      })
  );
});

describe("teak exit codes", () => {
  it.live("a missing card exits with the not-found code and a JSON error", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards/missing", () =>
        json({ code: "NOT_FOUND", error: "Card not found" }, 404)
      );

      const result = yield* teak("--json", "cards", "get", "missing");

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
    })
  );

  it.live("a rejected API key exits with the auth code", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/tags", () =>
        json({ code: "INVALID_API_KEY", error: "Invalid API key" }, 401)
      );

      const result = yield* teak("tags", "list");

      expect(result.code).toBe(EXIT.auth);
      expect(result.stderr).toContain("Invalid API key");
    })
  );

  it.live("rate limiting exits with the rate-limited code", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards", () =>
        json({ code: "RATE_LIMITED", error: "Slow down" }, 429)
      );

      const result = yield* teak("cards", "list");

      expect(result.code).toBe(EXIT.rateLimited);
      expect(result.stderr).toContain("Slow down");
    })
  );
});

describe("teak batch and fallback behavior", () => {
  it.live("add --url leaves stdin to the shell loop that runs it", () =>
    Effect.gen(function* () {
      routes.set("POST /v1/cards", () =>
        json({ appUrl: "https://app/", cardId: "card_l", status: "created" })
      );
      const result = yield* teakWithStdin(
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
    })
  );

  it.live("piped text that names a file is saved as text, not uploaded", () =>
    Effect.gen(function* () {
      const secret = join(workDirectory, "private-notes.txt");
      writeFileSync(secret, "do not upload");
      routes.set("POST /v1/cards", () =>
        json({ appUrl: "https://app/", cardId: "card_t", status: "created" })
      );
      const result = yield* teakWithStdin(secret, false, "add");
      expect(result.code).toBe(0);
      expect(requests.map((r) => r.path)).toEqual(["/v1/cards"]);
      expect(JSON.parse(requests[0]?.body ?? "{}").content).toBe(secret);
    })
  );

  it.live("a link followed by words is a note, not a malformed url", () =>
    Effect.gen(function* () {
      routes.set("POST /v1/cards", () =>
        json({ appUrl: "https://app/", cardId: "card_n", status: "created" })
      );
      yield* teak("add", "https://example.com is a great site");
      const body = JSON.parse(requests[0]?.body ?? "{}");
      expect(body.content).toBe("https://example.com is a great site");
      expect(body).not.toHaveProperty("url");

      requests.length = 0;
      yield* teakWithStdin("https://example.com/piped\n", false, "add");
      expect(JSON.parse(requests[0]?.body ?? "{}").url).toBe(
        "https://example.com/piped"
      );
    })
  );

  it.live("add and bulk send an idempotency key, new for each run", () =>
    Effect.gen(function* () {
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
      yield* teak("add", "first");
      yield* teak("add", "first");
      yield* teakWithStdin(
        '[{"content":"x"}]',
        false,
        "cards",
        "bulk",
        "create"
      );
      const keys = requests.map((r) => r.idempotencyKey);
      expect(keys).toHaveLength(3);
      expect(keys.every((key) => key?.startsWith("teak-cli-"))).toBe(true);
      expect(new Set(keys).size).toBe(3);
    })
  );

  it.live("rm tries every id and reports which ones failed", () =>
    Effect.gen(function* () {
      routes.set(
        "POST /v1/cards/bulk",
        bulkAnswers({ bogus: ["NOT_FOUND", "Card not found"] })
      );

      const result = yield* teak("rm", "card_a", "bogus", "card_b");

      expect(result.code).toBe(EXIT.notFound);
      expect(result.stdout).toContain("Moved card_a to Trash");
      expect(result.stdout).toContain("Moved card_b to Trash");
      expect(result.stdout).not.toContain("Moved bogus");
      expect(result.stderr).toContain("bogus: Card not found");
    })
  );

  it.live("cards thumbnail uploads an image and applies it", () =>
    Effect.gen(function* () {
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

      const result = yield* teak("cards", "thumbnail", "card_a", image);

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
    })
  );

  it.live("cards thumbnail refuses an SVG before uploading", () =>
    Effect.gen(function* () {
      const image = join(workDirectory, "logo.svg");
      writeFileSync(image, "<svg/>");
      const result = yield* teak("cards", "thumbnail", "card_a", image);
      expect(result.code).toBe(EXIT.usage);
      expect(result.stderr).toContain(
        "Use a JPEG, PNG, WebP, GIF or AVIF image."
      );
      expect(requests).toHaveLength(0);
    })
  );

  it.live(
    "open prints the link and exits cleanly when no browser can start",
    () =>
      Effect.gen(function* () {
        routes.set("GET /v1/cards/card_a", () => json(card("card_a")));

        // A PATH holding only an empty directory means xdg-open (or open) can't
        // be found. An empty PATH isn't enough: Bun then searches the default
        // system path, where CI runners have xdg-open.
        const emptyPath = mkdtempSync(join(tmpdir(), "teak-cli-no-browser-"));
        const result = yield* teakWithEnv(
          { PATH: emptyPath },
          "open",
          "card_a"
        );
        rmSync(emptyPath, { force: true, recursive: true });

        expect(result.code).toBe(0);
        expect(result.stdout.trim()).toBe(
          "https://teakvault.com/app/?card=card_a"
        );
        expect(result.stderr).toContain("Couldn't open a browser");
        expect(result.stderr).not.toContain("ENOENT");
      })
  );

  it.live("bulk create accepts an {items} file and lists each result", () =>
    Effect.gen(function* () {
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

      const result = yield* teak("cards", "bulk", "create", "--file", input);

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
    })
  );

  it.live(
    "bulk leaves a card id that isn't found out of the retry and says how to find it",
    () =>
      Effect.gen(function* () {
        routes.set(
          "POST /v1/cards/bulk",
          bulkAnswers({
            busy: ["INTERNAL_ERROR", "Failed to archive card"],
            nope: ["NOT_FOUND", "Card not found"],
          })
        );
        const result = yield* teakWithStdin(
          JSON.stringify([
            { cardId: "card_a" },
            { cardId: "nope" },
            { cardId: "busy" },
          ]),
          false,
          "cards",
          "bulk",
          "archive"
        );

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
      })
  );

  it.live("bulk keeps a card whose folder isn't found in the retry", () =>
    Effect.gen(function* () {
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
      const result = yield* teakWithStdin(
        JSON.stringify([{ cardId: "card_a", folderId: "gone" }]),
        false,
        "cards",
        "bulk",
        "addToFolder"
      );

      expect(result.stderr).toContain(
        "Retry just the failed cards (card_a) with their items in a new file."
      );
      expect(result.stderr).not.toContain("Find a card's id with:");
    })
  );

  it.live("bulk with only missing card ids offers no retry", () =>
    Effect.gen(function* () {
      routes.set(
        "POST /v1/cards/bulk",
        bulkAnswers({ nope: ["NOT_FOUND", "Card not found"] })
      );
      const result = yield* teakWithStdin(
        JSON.stringify([{ cardId: "nope" }]),
        false,
        "cards",
        "bulk",
        "delete"
      );

      expect(result.stderr).not.toContain("Retry");
      expect(result.stderr).toContain("Find a card's id with:");
    })
  );
});

describe("teak design rules", () => {
  it.live(
    "an unknown option with --json is one JSON line on stderr, exit 2",
    () =>
      Effect.gen(function* () {
        const result = yield* teak("--json", "ls", "--zzz", "red");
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
      })
  );

  it.live(
    "a missing argument or unknown command names the help to read next",
    () =>
      Effect.gen(function* () {
        const missing = yield* teak("tags", "rename");
        expect(missing.code).toBe(EXIT.usage);
        expect(missing.stderr).toBe(
          "Missing required argument: from\nSee the options with: teak tags rename --help\n"
        );
        const afterGlobal = yield* teak("--fields", "id", "folders", "get");
        expect(afterGlobal.stderr).toContain(
          "See the options with: teak folders get --help"
        );
        const unknown = yield* teak("cards", "bogus");
        expect(unknown.stderr).toBe(
          'Unknown subcommand "bogus" for "teak cards"\nSee the options with: teak cards --help\n'
        );
        expect((yield* teak("bogus")).stderr).toContain(
          "See the commands and options with: teak --help"
        );
        expect((yield* teak("cards", "--", "get")).stderr).toBe(
          'Unexpected positional argument: "get"\nSee the options with: teak cards --help\n'
        );
        expect(
          (yield* teak("cards", "pins", "--tag", "x", "order")).stderr
        ).toContain("See the options with: teak cards pins order --help");
        const group = yield* teak("cards");
        expect(group.code).toBe(EXIT.usage);
        expect(group.stderr).toContain("teak cards list");
        expect(group.stderr).not.toContain("(outputHelp)");
        expect(group.stderr).not.toContain("See the options with");
        expect(requests).toHaveLength(0);
      })
  );

  it.live("--fields keeps only those keys, and needs --json", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards", () =>
        json({
          items: [card("card_a", { url: "https://example.com" })],
          pageInfo: { hasMore: false, nextCursor: null },
        })
      );
      const result = yield* teak("--json", "--fields", "id,url", "ls");
      expect(JSON.parse(result.stdout)).toEqual({
        items: [{ id: "card_a", url: "https://example.com" }],
        pageInfo: { hasMore: false, nextCursor: null },
      });
      requests.length = 0;
      const refused = yield* teak("--fields", "id", "ls");
      expect(refused.code).toBe(EXIT.usage);
      expect(refused.stderr).toContain("--fields works with --json");
      expect(requests).toHaveLength(0);
    })
  );

  it.live("tags --dry-run counts the cards and changes nothing", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/tags", () =>
        json({ items: [{ count: 12, name: "Design" }] })
      );
      const rename = yield* teak("tags", "rename", "design", "ux", "--dry-run");
      expect(rename.stdout.trim()).toBe(
        'Would rename "design" to "ux" on 12 cards in your library, and on any in Archive and Trash. Nothing changed.'
      );
      const remove = yield* teak(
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
    })
  );

  it.live("bulk --dry-run checks the input and sends nothing", () =>
    Effect.gen(function* () {
      const input = join(workDirectory, "bulk-dry.json");
      writeFileSync(
        input,
        JSON.stringify([
          { cardId: "a", isFavorited: true },
          { cardId: "b", isFavorited: false },
        ])
      );
      const result = yield* teak(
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
      const refused = yield* teak(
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
    })
  );

  it.live("--timeout also cuts off a status read that is still going", () =>
    Effect.gen(function* () {
      let calls = 0;
      routes.set("GET /v1/tags/operations/op_2", () =>
        Effect.runPromise(
          Effect.gen(function* () {
            calls += 1;
            if (calls > 1) {
              yield* Effect.sleep("5000 millis");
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
          })
        )
      );
      const started = Date.now();
      const result = yield* teak(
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
    })
  );

  it.live(
    "a partly failed batch counts the failures and prints the retry",
    () =>
      Effect.gen(function* () {
        routes.set(
          "POST /v1/cards/bulk",
          bulkAnswers({ busy: ["INTERNAL_ERROR", "Failed to restore card"] })
        );
        const result = yield* teak("restore", "card_a", "busy");
        expect(result.stdout.trim()).toBe("Restored card_a");
        expect(result.stderr.trim().split("\n")).toEqual([
          "busy: Failed to restore card",
          "1 of 2 cards done; 1 failed.",
          "Retry the failed ones: teak restore busy",
        ]);
      })
  );

  it.live(
    "an id that isn't found isn't retried; the batch says how to find ids",
    () =>
      Effect.gen(function* () {
        routes.set(
          "POST /v1/cards/bulk",
          bulkAnswers({
            busy: ["INTERNAL_ERROR", "Failed to archive card"],
            nope: ["NOT_FOUND", "Card not found"],
          })
        );
        const mixed = yield* teak("archive", "card_a", "nope", "busy");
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
        const missing = yield* teak("rm", "nope");
        expect(missing.stderr).not.toContain("Retry");
        expect(missing.stderr).toContain("Find a card's id with");
      })
  );

  it.live(
    "a bulk route that answers 404 as a whole is retried, not called a missing card",
    () =>
      Effect.gen(function* () {
        routes.set("POST /v1/cards/bulk", () =>
          json({ code: "NOT_FOUND", error: "No such route" }, 404)
        );
        const result = yield* teak("archive", "card_a");
        expect(result.stderr).toContain(
          "Retry the failed ones: teak archive card_a"
        );
        expect(result.stderr).not.toContain("Find a card's id with");
      })
  );

  it.live("a 404 on a one-card-at-a-time batch stays retryable", () =>
    Effect.gen(function* () {
      const result = yield* teak("refresh", "card_a");
      expect(result.stderr).toContain(
        "Retry the failed ones: teak refresh card_a"
      );
      expect(result.stderr).not.toContain("Find a card's id with");
    })
  );

  it.live(
    "a retry keeps an explicit --api-url and asks for the key again",
    () =>
      Effect.gen(function* () {
        routes.set(
          "POST /v1/cards/bulk",
          bulkAnswers({ gone: ["INTERNAL_ERROR", "Failed to restore card"] })
        );
        const url = server.url.toString();
        const result = yield* teakWithEnv(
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
      })
  );
});

describe("teak CLI guidelines", () => {
  const ESC = String.fromCharCode(27);
  const BEL = String.fromCharCode(7);
  const hostile = `Title ${ESC}]0;owned${BEL}${ESC}[31mred${ESC}[0m end`;

  it.live(
    "saved text can't send escape sequences to the terminal; JSON keeps it escaped",
    () =>
      Effect.gen(function* () {
        routes.set("GET /v1/cards/card_x", () =>
          json(card("card_x", { content: hostile, notes: hostile }))
        );
        routes.set("GET /v1/cards", () =>
          json({
            items: [card("card_x", { content: hostile })],
            pageInfo: { hasMore: false, nextCursor: null },
          })
        );
        const detail = yield* teak("cards", "get", "card_x");
        expect(detail.code).toBe(0);
        expect(detail.stdout).not.toContain(ESC);
        expect(detail.stdout).not.toContain(BEL);
        expect(detail.stdout).toContain("Title ]0;owned[31mred[0m end");
        const listing = yield* teak("ls");
        expect(listing.stdout).not.toContain(ESC);
        const asJson = yield* teak("--json", "cards", "get", "card_x");
        expect(asJson.stdout).toContain("\\u001b]0;owned");
        expect(JSON.parse(asJson.stdout).content).toBe(hostile);
      })
  );

  it.live("a server's message can't send escape sequences either", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards/card_x", () =>
        json({ code: "NOT_FOUND", error: `Gone ${ESC}[2J` }, 404)
      );
      const result = yield* teak("cards", "get", "card_x");
      expect(result.code).toBe(EXIT.notFound);
      expect(result.stderr).not.toContain(ESC);
      expect(result.stderr).toContain("Gone [2J");
    })
  );

  it.live(
    "folders delete and highlights delete need --yes when no one can answer",
    () =>
      Effect.gen(function* () {
        const folder = yield* teak("--json", "folders", "delete", "Reading");
        expect(folder.code).toBe(EXIT.usage);
        expect(folder.stdout).toBe("");
        expect(JSON.parse(folder.stderr).error).toMatchObject({
          code: "USAGE",
          message: "Deleting a folder can't be undone; add --yes to confirm",
          reason: "confirmation_required",
        });
        const highlight = yield* teak("highlights", "delete", "h_1");
        expect(highlight.code).toBe(EXIT.usage);
        expect(highlight.stderr).toContain(
          "Deleting a highlight can't be undone; add --yes to confirm"
        );
        expect(requests).toHaveLength(0);
      })
  );

  it.live(
    "an unknown --fields name on a read is a usage error that lists the fields",
    () =>
      Effect.gen(function* () {
        routes.set("GET /v1/cards/card_a", () => json(card("card_a")));
        const result = yield* teak(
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
      })
  );

  it.live(
    "an unknown --fields name after a change prints the result and warns",
    () =>
      Effect.gen(function* () {
        routes.set("PATCH /v1/cards/card_a/favorite", () =>
          json(card("card_a", { isFavorited: true }))
        );
        const result = yield* teak(
          "--json",
          "--fields",
          "id,nope",
          "fav",
          "card_a"
        );
        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ id: "card_a" });
        const { warning } = JSON.parse(result.stderr);
        expect(warning.reason).toBe("unknown_fields");
        expect(warning.unknownFields).toEqual(["nope"]);
        expect(warning.message).toContain("The change was made.");
      })
  );

  it.live("every bad value is reported at once, before any request", () =>
    Effect.gen(function* () {
      const result = yield* teak(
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
      const text = yield* teak("ls", "--limit", "zero", "--type", "spaceship");
      expect(text.stderr).toContain(
        "limit must be a whole number of 1 or more"
      );
      const fraction = yield* teak("ls", "--limit", "1.5");
      expect(fraction.code).toBe(EXIT.usage);
      expect(fraction.stderr).toContain(
        'Invalid value for flag --limit: "1.5". limit must be a whole number of 1 or more'
      );
      expect(text.stderr).toContain("type must be one of");
    })
  );

  it.live("errors carry a reason a script can branch on", () =>
    Effect.gen(function* () {
      const missing = yield* teak("--json", "cards", "get");
      expect(missing.code).toBe(EXIT.usage);
      expect(JSON.parse(missing.stderr).error.reason).toBe("missing_input");
      routes.set("GET /v1/me", () =>
        json({ code: "INVALID_API_KEY", error: "Invalid API key" }, 401)
      );
      const auth = yield* teak("--json", "whoami");
      expect(JSON.parse(auth.stderr).error.reason).toBe("login_required");
    })
  );

  it.live("--tag repeats to match any of several tags", () =>
    Effect.gen(function* () {
      routes.set("GET /v1/cards", () =>
        json({
          items: [card("card_a")],
          pageInfo: { hasMore: false, nextCursor: null },
          searchMode: "keyword",
        })
      );
      // Tags joined into the search aren't text meaning search could miss.
      const tagsOnly = yield* teak("ls", "--tag", "a", "--tag", "b");
      expect(tagsOnly.stderr).not.toContain("mode: keyword");
      const typed = yield* teak("ls", "-q", "cozy", "--tag", "a", "--tag", "b");
      expect(typed.stderr).toContain("mode: keyword");
      yield* teak("ls", "--tag", "design");
      expect(
        new URL(`http://x${requests.at(-1)?.path}`).searchParams.get("tag")
      ).toBe("design");
      yield* teak("ls", "-q", "fonts", "--tag", "design", "--tag", "web type");
      const params = new URL(`http://x${requests.at(-1)?.path}`).searchParams;
      expect(params.get("tag")).toBeNull();
      expect(params.get("q")).toBe('(fonts) (tag:design OR tag:"web type")');
      yield* teak("search", "alpha OR beta", "--tag", "red", "--tag", "blue");
      expect(
        new URL(`http://x${requests.at(-1)?.path}`).searchParams.get("q")
      ).toBe("(alpha OR beta) (tag:red OR tag:blue)");
    })
  );

  it.live(
    "download -o - writes the file to stdout, and -o json is refused",
    () =>
      Effect.gen(function* () {
        routes.set("GET /v1/cards/card_f", () =>
          json(
            card("card_f", {
              fileName: "poster.png",
              fileUrl: `${server.url}files/poster.png`,
            })
          )
        );
        routes.set("GET /files/poster.png", () => new Response("png-bytes"));
        const piped = yield* teak("download", "card_f", "-o", "-");
        expect(piped.code).toBe(0);
        expect(piped.stdout).toBe("png-bytes");
        expect(existsSync(join(workDirectory, "-"))).toBe(false);
        requests.length = 0;
        const withJson = yield* teak("--json", "download", "card_f", "-o", "-");
        expect(withJson.code).toBe(EXIT.usage);
        const named = yield* teak("download", "card_f", "-o", "json");
        expect(named.code).toBe(EXIT.usage);
        expect(named.stderr).toContain("add --json");
        expect(requests).toHaveLength(0);
      })
  );

  it.live('a file named "-" saves as ./-, never to stdout', () =>
    Effect.gen(function* () {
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
      const result = yield* teak("--json", "download", "card_d");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ path: "./-" });
      expect(readFileSync(target, "utf8")).toBe("dash-bytes");
      rmSync(target, { force: true });
    })
  );

  it.live(
    "a saved file appears whole, with no partial file left beside it",
    () =>
      Effect.gen(function* () {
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
        expect((yield* teak("download", "card_f")).code).toBe(0);
        body = "second";
        expect((yield* teak("download", "card_f")).code).toBe(EXIT.usage);
        expect(readFileSync(target, "utf8")).toBe("first");
        expect((yield* teak("download", "card_f", "--force")).code).toBe(0);
        expect(readFileSync(target, "utf8")).toBe("second");
        const { readdirSync } = yield* Effect.promise(() => import("node:fs"));
        expect(
          readdirSync(workDirectory).filter((name) => name.endsWith(".part"))
        ).toEqual([]);
      })
  );

  it.live("--api-key - reads the key from stdin", () =>
    Effect.gen(function* () {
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
      const result = yield* teakWithStdin(
        "teak_from_stdin\n",
        false,
        "--api-key",
        "-",
        "whoami"
      );
      expect(result.code).toBe(0);
      expect(requests.at(-1)?.auth).toBe("Bearer teak_from_stdin");
      const empty = yield* teakWithStdin("", false, "--api-key", "-", "whoami");
      expect(empty.code).toBe(EXIT.usage);
      expect(empty.stderr).toContain("read no key");
    })
  );

  it.live("Ctrl+C during a wait says the job keeps going, and exits 130", () =>
    Effect.gen(function* () {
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
        yield* Effect.sleep("50 millis");
      }
      child.kill("SIGINT");
      const [code, stdout, stderr] = yield* Effect.all(
        [
          Effect.promise(() => child.exited),
          Effect.promise(() => new Response(child.stdout).text()),
          Effect.promise(() => new Response(child.stderr).text()),
        ],
        { concurrency: "unbounded" }
      );
      expect(code).toBe(130);
      expect(stdout).toBe("");
      expect(stderr).toBe(
        "Stopped.\nThe export keeps going on Teak. Check on it with: teak export status\n"
      );
    })
  );
});
