import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { FILES_EXPORT_MANIFEST_VERSION } from "@teak/shared/files/storage";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { unzipSync } from "fflate";
import { zipDirectory, zipEntry } from "../../storage/zip";
import { failed, failureText } from "../../test/effects";
import { FakeBucket, makePng } from "../../test/testsupport";
import {
  buildExportIntoBucket as buildExport,
  checkExportManifest,
  ExportManifestInvalid,
  ExportTooLarge,
} from "./archive";

const buildExportIntoBucket = (
  bucket: FakeBucket,
  ...args: Parameters<typeof buildExport> extends [unknown, ...infer Rest]
    ? Rest
    : never
) => buildExport(bucket as unknown as R2Bucket, ...args);

// The resume tests use small parts, so one part plus a short last part takes
// kilobytes instead of the 33 MiB the 32 MiB production part size needs.
const PART_BYTES = 64 * 1024;
const LARGE_BYTES = PART_BYTES + 2 * 1024;

const encodeBase64 = (text: string): string =>
  Buffer.from(text, "utf8").toString("base64");

describe("export manifest parsing", () => {
  const valid = {
    v: FILES_EXPORT_MANIFEST_VERSION,
    maxBytes: 1024,
    entries: [{ path: "cards.json", contentBase64: encodeBase64("{}") }],
  };

  test("rejects malformed json, bad versions, and unsafe paths", () => {
    expect(() => Result.getOrThrow(checkExportManifest("not-json"))).toThrow(
      ExportManifestInvalid
    );
    expect(() =>
      Result.getOrThrow(
        checkExportManifest(JSON.stringify({ ...valid, v: 99 }))
      )
    ).toThrow(ExportManifestInvalid);
    expect(() =>
      Result.getOrThrow(
        checkExportManifest(
          JSON.stringify({
            ...valid,
            entries: [{ path: "../escape", contentBase64: "" }],
          })
        )
      )
    ).toThrow(ExportManifestInvalid);
    expect(() =>
      Result.getOrThrow(
        checkExportManifest(
          JSON.stringify({ ...valid, entries: [{ path: "/abs" }] })
        )
      )
    ).toThrow(ExportManifestInvalid);
    expect(() =>
      Result.getOrThrow(
        checkExportManifest(JSON.stringify({ ...valid, entries: [{}] }))
      )
    ).toThrow(ExportManifestInvalid);
  });
});

describe("build-export op", () => {
  it.live("streams inline and stored entries into a valid zip archive", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      bucket.objects.set("users/a/file/a.png", { bytes: makeZipPng() });

      const manifest = {
        v: FILES_EXPORT_MANIFEST_VERSION,
        maxBytes: 1024 * 1024 * 1024,
        entries: [
          { path: "manifest.json", contentBase64: encodeBase64('{"ok":true}') },
          { path: "cards.json", contentBase64: encodeBase64('{"cards":[]}') },
          { path: "files/a.png", storageKey: "users/a/file/a.png" },
        ],
      };
      bucket.objects.set("exports/manifest.json", {
        bytes: new TextEncoder().encode(JSON.stringify(manifest)),
      });

      const result = yield* buildExportIntoBucket(
        bucket,
        "exports/manifest.json",
        "exports/artifact.zip",
        "teak-export.zip"
      );

      expect(result.filesIncluded).toBe(1);
      expect(result.filesOmitted).toBe(0);
      expect(result.omittedPaths).toEqual([]);
      expect(result.artifactBytes).toBeGreaterThan(0);

      const zip = bucket.multipartCompletions.find(
        (entry) => entry.key === "exports/artifact.zip"
      );
      expect(zip).toBeDefined();

      const unzipped = unzipSync(zip!.bytes);
      expect(Object.keys(unzipped).sort()).toEqual([
        "cards.json",
        "files/a.png",
        "manifest.json",
      ]);
      expect(new TextDecoder().decode(unzipped["manifest.json"])).toBe(
        '{"ok":true}'
      );
      expect(unzipped["files/a.png"]).toEqual(makeZipPng());
    })
  );
  it.live("a large stored file spans several parts and reads back whole", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const big = new Uint8Array(6 * 1024 * 1024);
      for (let index = 0; index < big.length; index += 1) {
        big[index] = (index * 31 + Math.floor(index / 4096)) % 256;
      }
      bucket.objects.set("users/a/file/big.bin", { bytes: big });
      bucket.objects.set("exports/manifest.json", {
        bytes: new TextEncoder().encode(
          JSON.stringify({
            v: FILES_EXPORT_MANIFEST_VERSION,
            maxBytes: 1024 * 1024 * 1024,
            entries: [
              { path: "cards.json", contentBase64: encodeBase64("[]") },
              { path: "files/big.bin", storageKey: "users/a/file/big.bin" },
            ],
          })
        ),
      });

      const result = yield* buildExportIntoBucket(
        bucket,
        "exports/manifest.json",
        "exports/artifact.zip",
        "teak-export.zip",
        5 * 1024 * 1024
      );

      const zip = bucket.multipartCompletions.find(
        (entry) => entry.key === "exports/artifact.zip"
      );
      expect(result.artifactBytes).toBe(zip!.bytes.byteLength);
      expect(result.artifactBytes).toBeGreaterThan(big.length);
      expect(unzipSync(zip!.bytes)["files/big.bin"]).toEqual(big);

      bucket.objects.set("imports/export.zip", { bytes: zip!.bytes });
      const directory = yield* zipDirectory(
        bucket as never,
        "imports/export.zip"
      );
      const entry = directory.entries.find(
        (candidate) => candidate.name === "files/big.bin"
      );
      expect(
        yield* zipEntry(
          bucket as never,
          "imports/export.zip",
          directory,
          entry!,
          16 * 1024 * 1024
        )
      ).toEqual(big);
    })
  );

  it.live("fails instead of leaving out a file R2 could not read", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const manifest = {
        v: FILES_EXPORT_MANIFEST_VERSION,
        maxBytes: 1024 * 1024 * 1024,
        entries: [{ path: "files/a.png", storageKey: "users/a/file/a.png" }],
      };
      bucket.objects.set("m.json", {
        bytes: new TextEncoder().encode(JSON.stringify(manifest)),
      });
      bucket.objects.set("users/a/file/a.png", { bytes: makePng(2, 2) });
      const get = bucket.get.bind(bucket);
      bucket.get = ((key: string, options?: R2GetOptions) =>
        key === "users/a/file/a.png"
          ? Promise.reject(new Error("We encountered an internal error."))
          : get(key, options)) as typeof bucket.get;

      expect(
        yield* failureText(
          buildExportIntoBucket(bucket, "m.json", "out.zip", "teak-export.zip")
        )
      ).toContain("internal error");
    })
  );

  it.live("aborts with a size error when the manifest exceeds its cap", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const manifest = {
        v: FILES_EXPORT_MANIFEST_VERSION,
        maxBytes: 10,
        entries: [
          { path: "big.bin", contentBase64: encodeBase64("0123456789abcdef") },
        ],
      };
      bucket.objects.set("m2.json", {
        bytes: new TextEncoder().encode(JSON.stringify(manifest)),
      });

      expect(
        yield* failed(
          buildExportIntoBucket(bucket, "m2.json", "out.zip", "t.zip")
        )
      ).toBeInstanceOf(ExportTooLarge);
      expect(bucket.multipartCompletions).toHaveLength(0);
    })
  );

  it.live("a resumed archive matches one built in a single attempt", () =>
    Effect.gen(function* () {
      const manifest = {
        v: FILES_EXPORT_MANIFEST_VERSION,
        maxBytes: 64 * 1024 * 1024,
        entries: [
          { path: "cards.json", contentBase64: encodeBase64('{"cards":[]}') },
          { path: "large.bin", storageKey: "large.bin" },
        ],
      };
      const seed = (bucket: FakeBucket) => {
        bucket.objects.set("large.bin", {
          bytes: patternedBytes(LARGE_BYTES),
        });
        bucket.objects.set("m.json", {
          bytes: new TextEncoder().encode(JSON.stringify(manifest)),
        });
      };
      const startedAt = new Date("2026-01-01T10:00:00Z");

      setSystemTime(startedAt);
      const reference = new FakeBucket();
      seed(reference);
      yield* buildExportIntoBucket(
        reference,
        "m.json",
        "out.zip",
        "out.zip",
        PART_BYTES
      );

      const bucket = new FakeBucket();
      seed(bucket);
      bucket.failMultipartPartOnce.add(2);
      expect(
        yield* failureText(
          buildExportIntoBucket(
            bucket,
            "m.json",
            "out.zip",
            "out.zip",
            PART_BYTES
          )
        )
      ).toContain("multipart_part_2_failed");
      setSystemTime(new Date("2026-01-01T11:00:00Z"));
      yield* buildExportIntoBucket(
        bucket,
        "m.json",
        "out.zip",
        "out.zip",
        PART_BYTES
      );

      expect(
        Buffer.compare(
          bucket.storedBytes("out.zip")!,
          reference.storedBytes("out.zip")!
        )
      ).toBe(0);
    })
  );
});

afterEach(() => {
  setSystemTime();
});

const patternedBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    bytes[index] = index % 251;
  }
  return bytes;
};

const makeZipPng = (): Uint8Array => makePng(1, 1);
