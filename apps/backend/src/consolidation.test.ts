import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";
import type { FilesOpsEnv } from "./ops/ops";
import { handleOp, opCall } from "./test/opsHarness";
import { FakeBucket } from "./test/testsupport";

const envFor = (bucket: FakeBucket): FilesOpsEnv => ({
  BUCKET: bucket as unknown as R2Bucket,
  FILES_SIGNING_SECRET: "test-secret",
});

describe("signed file operations", () => {
  it.live("malformed archive JSON is a non-retryable input failure", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const key = "users/u/imports/job/source.zip";
      const bytes = zipSync({
        "manifest.json": strToU8('{"version":1,"cards":[}'),
      });
      bucket.objects.set(key, { bytes });
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("index-import-source", {
            sourceKey: key,
            mode: "archive",
            expectedSize: bytes.length,
          }),
          envFor(bucket)
        )
      );
      expect(response.outcome).toBe("INVALID_INPUT");
      expect(response.body).toMatchObject({
        error: { code: "INVALID_INPUT", retryable: false },
      });
    })
  );
  it.live(
    "indexes and extracts through signed routes with source-version and user isolation",
    () =>
      Effect.gen(function* () {
        const bucket = new FakeBucket(),
          key = "users/u/imports/job/source.zip";
        const bytes = zipSync(
          {
            "manifest.json": strToU8(
              '{"version":1,"cards":[{"type":"document","file":{"path":"files/a.txt"}}]}'
            ),
            "files/a.txt": strToU8("Hello"),
          },
          { level: 0 }
        );
        bucket.objects.set(key, { bytes });
        const indexed = yield* Effect.promise(() =>
          handleOp(
            opCall("index-import-source", {
              sourceKey: key,
              mode: "archive",
              expectedSize: bytes.length,
            }),
            envFor(bucket)
          )
        );
        expect(indexed.outcome).toBe("ok");
        const page = indexed.body as {
          data: { sourceEtag: string; items: unknown[] };
        };
        expect(page.data.items).toEqual([
          {
            sourceIndex: 0,
            card: { type: "document", file: { path: "files/a.txt" } },
            file: { path: "files/a.txt", uncompressedSize: 5 },
          },
        ]);
        const extracted = yield* Effect.promise(() =>
          handleOp(
            opCall("extract-import-files", {
              archiveKey: key,
              sourceEtag: page.data.sourceEtag,
              entries: [
                {
                  path: "files/a.txt",
                  destinationKey: "users/u/import-job/item/file/a.txt",
                },
              ],
            }),
            envFor(bucket)
          )
        );
        expect(extracted.outcome).toBe("ok");
        expect(
          bucket.storedBytes("users/u/import-job/item/file/a.txt")
        ).toEqual(strToU8("Hello"));
        const changed = yield* Effect.promise(() =>
          handleOp(
            opCall("read-import-markdown", {
              sourceKey: key,
              sourceEtag: '"old"',
              path: "files/a.txt",
            }),
            envFor(bucket)
          )
        );
        expect(changed.outcome).toBe("CONFLICT");
      })
  );
});
