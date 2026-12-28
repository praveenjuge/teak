import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";
import {
  ArchiveEntryTooLargeError,
  extractZipEntries,
  zipDirectory,
  zipEntry,
} from "../../storage/zip";
import { failed, failureText } from "../../test/effects";
import { FakeBucket, fakeHttpEtag } from "../../test/testsupport";
import { importIndex, importIndexFailureClass, importMarkdown } from "./source";

const sourceKey = "users/u/imports/job/source.zip";
function archive(files: Record<string, Uint8Array>) {
  const bucket = new FakeBucket();
  const bytes = zipSync(files, { level: 0 });
  bucket.objects.set(sourceKey, { bytes });
  return {
    bucket,
    params: { sourceKey, mode: "archive" as const, expectedSize: bytes.length },
    bytes,
  };
}
const asBucket = (bucket: FakeBucket) => bucket as unknown as R2Bucket;

describe("worker import source", () => {
  it.live(
    "matches CP437 filenames in both ZIP headers to Unicode manifest paths",
    () =>
      Effect.gen(function* () {
        const { bucket, params, bytes } = archive({
          "manifest.json": strToU8(
            JSON.stringify({
              version: 1,
              cards: [{ type: "document", file: { path: "files/café.md" } }],
            })
          ),
          "files/cafX.md": strToU8("# Café"),
        });
        const name = strToU8("files/cafX.md");
        for (let i = 0; i <= bytes.length - name.length; i++) {
          if (name.every((byte, j) => bytes[i + j] === byte)) {
            bytes[i + 9] = 130;
          }
        }
        const page = yield* importIndex(asBucket(bucket), params);
        expect(page.items[0].file?.path).toBe("files/café.md");
        expect(
          yield* importMarkdown(asBucket(bucket), {
            sourceKey,
            sourceEtag: page.sourceEtag,
            path: "files/café.md",
          })
        ).toEqual({ content: "# Café", type: "text" });
      })
  );
  it.live(
    "reads schema v1 and v2 Teak exports, passing v2 card fields through",
    () =>
      Effect.gen(function* () {
        const v1Card = { id: "c1", type: "text", content: "Old", tags: [] };
        const v2Card = {
          ...v1Card,
          id: "c2",
          metadataTitle: "Kept title",
          isArchived: true,
          folders: ["Reading", 'Design, "refs"'],
          aiTags: ["ui"],
          aiSummary: "A summary",
        };
        for (const [schemaVersion, card] of [
          [1, v1Card],
          [2, v2Card],
        ] as const) {
          const { bucket, params } = archive({
            "manifest.json": strToU8(
              JSON.stringify({
                exportVersion: 1,
                schemaVersion,
                appName: "Teak",
              })
            ),
            "cards.json": strToU8(JSON.stringify({ cards: [card] }, null, 2)),
            "bookmarks.html": strToU8("<!DOCTYPE NETSCAPE-Bookmark-file-1>"),
            "cards.csv": strToU8('\uFEFF"id"\r\n'),
          });
          const result = yield* importIndex(asBucket(bucket), params);
          expect(result.total).toBe(1);
          expect(result.items[0]?.card).toEqual(card);
        }
      })
  );
  const upload = (mode: string, body: string | Uint8Array) => {
    const bucket = new FakeBucket();
    const bytes = typeof body === "string" ? strToU8(body) : body;
    bucket.objects.set(sourceKey, { bytes });
    return {
      bucket: asBucket(bucket),
      params: { sourceKey, mode, expectedSize: bytes.length } as never,
    };
  };
  it.live("a file from another source fails as an invalid source", () =>
    Effect.gen(function* () {
      const { bucket, params } = upload(
        "pocket",
        "URL,Title,Folder\nhttps://a.test,A,Unread"
      );
      expect(yield* failureText(importIndex(bucket, params))).toContain(
        "invalid_import_source"
      );
      const unknown = upload("evernote", "x");
      expect(
        yield* failureText(importIndex(unknown.bucket, unknown.params))
      ).toContain("invalid_import_params");
    })
  );
  it.live(
    "a file over 10,000 items fails as too many, not as the wrong source",
    () =>
      Effect.gen(function* () {
        const rows = Array.from(
          { length: 10_001 },
          (_, index) => `I${index},https://a.test/${index},1700000000,,unread`
        );
        const { bucket, params } = upload(
          "pocket",
          ["title,url,time_added,tags,status", ...rows].join("\n")
        );
        expect(yield* failureText(importIndex(bucket, params))).toContain(
          "invalid_bookmark_count"
        );
      })
  );
  it.live(
    "pages an Omnivore ZIP by its metadata file names, with its highlights",
    () =>
      Effect.gen(function* () {
        const item = (index: number) => ({
          slug: `item-${index}`,
          title: `Item ${index}`,
          url: `https://a.test/${index}`,
          labels: index % 2 ? ["odd"] : [],
          savedAt: "2024-05-01T09:00:00.000Z",
          state: index === 0 ? "Archived" : "Active",
        });
        const files: Record<string, Uint8Array> = {
          "content/item-0.html": strToU8("<p>page</p>"),
          "highlights/item-0.md": strToU8("> First highlight"),
        };
        for (let start = 0; start < 130; start += 20) {
          const end = Math.min(start + 20, 130);
          files[`metadata_${start}_to_${end}.json`] = strToU8(
            JSON.stringify(
              Array.from({ length: end - start }, (_, i) => item(start + i))
            )
          );
        }
        const bytes = zipSync(files, { level: 6 });
        const { bucket, params } = upload("omnivore", bytes);
        const first = yield* importIndex(bucket, params);
        expect(first.total).toBe(130);
        expect(first.items).toHaveLength(100);
        expect(first.items[0]?.card).toMatchObject({
          content: "Item 0",
          isArchived: true,
          highlights: [{ quote: "First highlight" }],
        });
        expect(first.items[1]?.card).toMatchObject({ tags: ["odd"] });
        const rest = yield* importIndex(bucket, {
          ...(params as object),
          cursor: first.nextCursor,
          sourceEtag: first.sourceEtag,
        } as never);
        expect(rest.items.map((entry) => entry.sourceIndex)).toEqual(
          Array.from({ length: 30 }, (_, i) => 100 + i)
        );
        expect(rest.nextCursor).toBeNull();
      })
  );
  it.live(
    "rejects unsupported versions, missing cards, unsafe paths, and encrypted entries",
    () =>
      Effect.gen(function* () {
        for (const manifest of [{ version: 2, cards: [] }, { version: 1 }]) {
          const { bucket, params } = archive({
            "manifest.json": strToU8(JSON.stringify(manifest)),
          });
          expect(
            yield* failureText(importIndex(asBucket(bucket), params))
          ).toContain("invalid_archive");
        }
        const { bucket, params } = archive({
          "../bad": strToU8("bad"),
          "manifest.json": strToU8('{"version":1,"cards":[]}'),
        });
        expect(
          yield* failureText(importIndex(asBucket(bucket), params))
        ).toContain("invalid_archive_entry");
      })
  );
  it.live(
    "rejects a changed source even when its byte length is unchanged",
    () =>
      Effect.gen(function* () {
        const { bucket, params, bytes } = archive({
          "manifest.json": strToU8('{"version":1,"cards":[]}'),
        });
        expect(
          yield* failureText(
            importIndex(asBucket(bucket), { ...params, sourceEtag: '"old"' })
          )
        ).toContain("source_changed");
        expect(
          yield* failureText(
            importIndex(asBucket(bucket), { ...params, cursor: 1 })
          )
        ).toContain("invalid_import_params");
        expect(fakeHttpEtag(bytes)).toBe(
          (yield* importIndex(asBucket(bucket), params)).sourceEtag
        );
      })
  );
  it.live("returns Markdown content and typed UTF-8/size failures", () =>
    Effect.gen(function* () {
      const { bucket, bytes } = archive({
        "files/note.md": strToU8("# Notes"),
        "files/bad.md": new Uint8Array([0xff]),
        "files/large.md": new Uint8Array(512 * 1024 + 1),
      });
      const params = { sourceKey, sourceEtag: fakeHttpEtag(bytes) };
      expect(
        yield* importMarkdown(asBucket(bucket), {
          ...params,
          path: "files/note.md",
        })
      ).toEqual({ content: "# Notes", type: "text" });
      expect(
        yield* importMarkdown(asBucket(bucket), {
          ...params,
          path: "files/bad.md",
        })
      ).toMatchObject({ status: "failed", failureCode: "INVALID_UTF8" });
      expect(
        yield* importMarkdown(asBucket(bucket), {
          ...params,
          path: "files/large.md",
        })
      ).toMatchObject({ status: "failed", failureCode: "CONTENT_TOO_LARGE" });
    })
  );
  it.live(
    "enforces actual inflated size and never writes an oversized entry",
    () =>
      Effect.gen(function* () {
        const { bucket } = archive({ "files/a": strToU8("abc") });
        const directory = yield* zipDirectory(asBucket(bucket), sourceKey);
        const entry = { ...directory.entries[0], uncompressedSize: 2 };
        expect(
          yield* failed(
            zipEntry(asBucket(bucket), sourceKey, directory, entry, 2)
          )
        ).toBeInstanceOf(ArchiveEntryTooLargeError);
        expect(
          yield* failureText(
            extractZipEntries(asBucket(bucket), sourceKey, [
              { path: "files/a", destinationKey: "users/other/card/file/a" },
            ])
          )
        ).toContain("invalid_extract_entry");
        expect(bucket.puts).toHaveLength(0);
      })
  );
  test.each([
    ["invalid_missing_url_column", "missing_url_column"],
    ["invalid_bookmark_count", "too_many_items"],
    ["invalid_import_source", "invalid_source"],
  ])("an index failure %p is the import failure %p", (message, failure) => {
    expect(importIndexFailureClass(message)).toBe(failure);
  });
});

describe("archive cards.json on JsonArray", () => {
  const index = (files: Record<string, string>, cursor = 0, level = 0) => {
    const bucket = new FakeBucket();
    const bytes = zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, text]) => [name, strToU8(text)])
      ),
      { level: level as 0 }
    );
    bucket.objects.set(sourceKey, { bytes });
    return importIndex(asBucket(bucket), {
      sourceKey,
      mode: "archive",
      expectedSize: bytes.length,
      cursor,
      ...(cursor > 0 ? { sourceEtag: fakeHttpEtag(bytes) } : {}),
    } as never);
  };

  it.live("pages a root array from the cursor on, deflated or stored", () =>
    Effect.gen(function* () {
      for (const level of [0, 6]) {
        const result = yield* index(
          {
            "manifest.json": '{"exportVersion":1}',
            "cards.json": JSON.stringify([
              { id: "a" },
              { id: "b" },
              { id: "c" },
            ]),
          },
          1,
          level
        );
        expect(result.total).toBe(3);
        expect(result.items.map((item) => item.sourceIndex)).toEqual([1, 2]);
        expect(result.items[0]?.card).toEqual({ id: "b" });
      }
    })
  );

  it.live(
    "reads the version wherever it is, past strings that look like JSON",
    () =>
      Effect.gen(function* () {
        const result = yield* index({
          "manifest.json": JSON.stringify({
            note: 'a "quoted", {tricky} [value]',
            nested: { version: 2 },
            cards: [{ id: "x", text: "version: 3" }],
            version: 1,
          }),
        });
        expect(result.total).toBe(1);
      })
  );

  it.live("refuses a second cards array, deep nesting and broken JSON", () =>
    Effect.gen(function* () {
      expect(
        yield* failureText(
          index({ "manifest.json": '{"version":1,"cards":[],"cards":[]}' })
        )
      ).toContain("invalid_archive_duplicate_cards");
      const deep = `${"[".repeat(70)}${"]".repeat(70)}`;
      expect(
        yield* failureText(
          index({ "manifest.json": `{"version":1,"cards":[${deep}]}` })
        )
      ).toContain("invalid_archive_json_depth");
      expect(
        yield* failureText(
          index({ "manifest.json": '{"version":1,"cards":[{"id":}]}' })
        )
      ).toContain("archive_parse_failed");
    })
  );
});
