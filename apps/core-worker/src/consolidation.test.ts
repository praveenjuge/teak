import { describe, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import type { FilesOpsEnv } from "./ops";
import { handleOp, opCall } from "./test/opsHarness";
import { FakeBucket } from "./test/testsupport";

const envFor = (bucket: FakeBucket): FilesOpsEnv => ({
  BUCKET: bucket as unknown as R2Bucket,
  FILES_SIGNING_SECRET: "test-secret",
});

describe("signed file operations", () => {
  test("malformed archive JSON is a non-retryable input failure", async () => {
    const bucket = new FakeBucket();
    const key = "users/u/imports/job/source.zip";
    const bytes = zipSync({
      "manifest.json": strToU8('{"version":1,"cards":[}'),
    });
    bucket.objects.set(key, { bytes });
    const response = await handleOp(
      opCall("index-import-source", {
        sourceKey: key,
        mode: "archive",
        expectedSize: bytes.length,
      }),
      envFor(bucket)
    );
    expect(response.outcome).toBe("INVALID_INPUT");
    expect(response.body).toMatchObject({
      error: { code: "INVALID_INPUT", retryable: false },
    });
  });
  test("indexes and extracts through signed routes with source-version and user isolation", async () => {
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
    const indexed = await handleOp(
      opCall("index-import-source", {
        sourceKey: key,
        mode: "archive",
        expectedSize: bytes.length,
      }),
      envFor(bucket)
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
    const extracted = await handleOp(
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
    );
    expect(extracted.outcome).toBe("ok");
    expect(bucket.storedBytes("users/u/import-job/item/file/a.txt")).toEqual(
      strToU8("Hello")
    );
    const changed = await handleOp(
      opCall("read-import-markdown", {
        sourceKey: key,
        sourceEtag: '"old"',
        path: "files/a.txt",
      }),
      envFor(bucket)
    );
    expect(changed.outcome).toBe("CONFLICT");
  });
});
