import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Result, Stream } from "effect";
import {
  bulkItems,
  getUploadFileInfo,
  mimeFor,
  parseSeed,
  program,
  queryOptions,
} from ".";
import { resolveAddInput } from "./files";
import { commandPaths, findCommand } from "./help";
import { collectPages } from "./library";
import { browserCommand, credentialSourceOrder } from "./runtime";

const runNode = <A, E>(
  effect: Effect.Effect<A, E, NodeServices.NodeServices>
) => Effect.runPromise(Effect.provide(effect, NodeServices.layer));

const fixtureDirectory = mkdtempSync(join(tmpdir(), "teak-cli-files-"));

afterAll(() => {
  rmSync(fixtureDirectory, { force: true, recursive: true });
});

describe("teak cli formatting", () => {
  test("covers representative expanded upload formats", () => {
    const expected = new Map([
      ["component.tsx", "text/tsx"],
      ["readme.mdx", "text/mdx"],
      ["bundle.zip", "application/zip"],
      ["vector.svg", "image/svg+xml"],
      ["motion.gif", "image/gif"],
      ["design.fig", "application/octet-stream"],
    ]);
    for (const [fileName, mimeType] of expected) {
      expect(mimeFor(fileName)).toBe(mimeType);
    }
  });

  it.live("rejects unknown and oversized files before network calls", () =>
    Effect.gen(function* () {
      const unknownPath = join(fixtureDirectory, "unknown.riv");
      writeFileSync(unknownPath, "riv");
      yield* Effect.promise(() =>
        expect(runNode(getUploadFileInfo(unknownPath))).rejects.toThrow(
          "unsupported file type"
        )
      );

      const oversizedPath = join(fixtureDirectory, "oversized.zip");
      writeFileSync(oversizedPath, "");
      truncateSync(oversizedPath, 100 * 1024 * 1024 + 1);
      yield* Effect.promise(() =>
        expect(runNode(getUploadFileInfo(oversizedPath))).rejects.toThrow(
          "at most"
        )
      );

      const oversizedMarkdownPath = join(fixtureDirectory, "oversized.md");
      writeFileSync(oversizedMarkdownPath, "");
      truncateSync(oversizedMarkdownPath, 512 * 1024 + 1);
      yield* Effect.promise(() =>
        expect(
          runNode(getUploadFileInfo(oversizedMarkdownPath))
        ).rejects.toThrow("512 KiB when encoded as UTF-8")
      );
    })
  );

  it.live("explicit file input wins before stdin is read", () =>
    Effect.promise(() =>
      expect(
        runNode(resolveAddInput(undefined, "/tmp/image.png"))
      ).resolves.toEqual({
        candidate: "/tmp/image.png",
        raw: "",
      })
    )
  );

  test("opens a link with query parameters on Windows without cmd", () => {
    const url =
      "https://auth.example/authorize?response_type=code&state=x&client_id=y";
    const [command, args] = browserCommand("win32", url);
    expect(command).not.toBe("cmd");
    expect(args.at(-1)).toBe(url);
    expect(browserCommand("darwin", url)).toEqual(["open", [url]]);
  });

  it.live("keeps positional Markdown whitespace intact", () =>
    Effect.gen(function* () {
      const raw = "\uFEFF  # Heading\r\n\r\nBody  \n";
      yield* Effect.promise(() =>
        expect(runNode(resolveAddInput(raw, undefined))).resolves.toEqual({
          candidate: raw,
          raw,
        })
      );
    })
  );

  it.live("--all reports keyword mode when any page fell back", () =>
    Effect.gen(function* () {
      const pages = [
        {
          items: [{ id: "a" }],
          pageInfo: { hasMore: true, nextCursor: "c1" },
          searchMode: "hybrid" as const,
        },
        {
          items: [{ id: "b" }],
          pageInfo: { hasMore: false, nextCursor: null },
          searchMode: "keyword" as const,
        },
      ];
      const page = yield* collectPages(
        Stream.fromIterable(pages as never[]),
        true
      );
      expect(page).toMatchObject({
        items: [{ id: "a" }, { id: "b" }],
        searchMode: "keyword",
      });
    })
  );

  test("shuffle passes its seed, and seeds must be whole numbers", () => {
    expect(parseSeed("42")).toEqual(Result.succeed(42));
    for (const value of ["4.2", "-1"]) {
      expect(
        Result.getOrThrow(Result.flip(parseSeed(value))).message
      ).toStartWith("seed must be a whole number");
    }
    expect(queryOptions({ sort: "shuffle", seed: 42 })).toMatchObject({
      sort: "shuffle",
      shuffleSeed: 42,
    });
    expect(queryOptions({ sort: "newest", seed: 42 })).not.toHaveProperty(
      "shuffleSeed"
    );
  });
});

describe("teak cli help", () => {
  test("every command has a --help description", () => {
    expect(
      commandPaths(program).filter(
        (path) =>
          !findCommand(program, path.split(" ")).spec.description?.trim()
      )
    ).toEqual([]);
  });
});

describe("teak bulk input", () => {
  test.each([
    ["a bare array", [{ content: "a" }]],
    ["the API's {items} body", { items: [{ content: "a" }] }],
  ])("accepts %s", (_label, input) => {
    expect(bulkItems(input)).toEqual([{ content: "a" }]);
  });

  test.each([null, "text", { cards: [] }, { items: "x" }])(
    "rejects %p",
    (input) => {
      expect(bulkItems(input)).toBeNull();
    }
  );
});

describe("teak credential storage", () => {
  const saved = { accessToken: "a", refreshToken: "r", expiresAt: 0 };

  test("an old fallback file loses to Keychain", () => {
    expect(credentialSourceOrder(JSON.stringify(saved))).toEqual([
      "keychain",
      "file",
    ]);
    expect(credentialSourceOrder("")).toEqual(["keychain", "file"]);
  });

  test("a fallback file written after a failed Keychain update wins", () => {
    expect(
      credentialSourceOrder(
        JSON.stringify({ ...saved, fallbackAuthority: true })
      )
    ).toEqual(["file"]);
  });
});
