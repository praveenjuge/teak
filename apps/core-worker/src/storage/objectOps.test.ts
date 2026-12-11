import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { OpFailure } from "../opFailure";
import type { FilesOpsEnv } from "../ops";
import { FakeBucket } from "../test/testsupport";
import {
  abortMultipart,
  finalizeUpload,
  multipartCompleted,
  R2WriteFailed,
  uploadFinalized,
} from "./objectOps";

const SOURCE = "users/u1/cards/pending/file/a.txt";
const DESTINATION = "users/u1/cards/stored/file/a.txt";

const envWith = (bucket: FakeBucket) =>
  ({ BUCKET: bucket as unknown as R2Bucket }) as unknown as FilesOpsEnv;

const withSource = () => {
  const bucket = new FakeBucket();
  bucket.objects.set(SOURCE, {
    bytes: new TextEncoder().encode("hello"),
    httpMetadata: { contentType: "text/plain" },
  });
  return bucket;
};

describe("object ops on Effect", () => {
  test("a failed put is an R2WriteFailed, thrown as R2 threw it", async () => {
    const bucket = withSource();
    const putError = new Error("r2 put down");
    bucket.put = () => Promise.reject(putError);
    const failure = await Effect.runPromise(
      Effect.flip(
        uploadFinalized(envWith(bucket), {
          destinationKey: DESTINATION,
          expectedEtag: null,
          expectedSize: undefined,
          readText: false,
          sourceKey: SOURCE,
        })
      )
    );
    expect(failure).toBeInstanceOf(R2WriteFailed);
    expect((failure as R2WriteFailed).key).toBe(DESTINATION);
    await expect(
      finalizeUpload(envWith(bucket), {
        destinationKey: DESTINATION,
        sourceKey: SOURCE,
      })
    ).rejects.toBe(putError);
  });

  test("text that isn't UTF-8 is invalid_utf8", async () => {
    const bucket = new FakeBucket();
    bucket.objects.set(SOURCE, { bytes: new Uint8Array([0xff, 0xfe, 0xfd]) });
    await expect(
      finalizeUpload(envWith(bucket), {
        destinationKey: DESTINATION,
        readText: true,
        sourceKey: SOURCE,
      })
    ).rejects.toThrow("invalid_utf8");
  });

  test("a stored object of another size is source_changed", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(
        multipartCompleted(envWith(withSource()), {
          expectedSize: 99,
          key: SOURCE,
          parts: [],
          uploadId: "u",
        })
      )
    );
    expect(failure).toBeInstanceOf(OpFailure);
    expect((failure as OpFailure).code).toBe("source_changed");
  });

  test("aborting an upload R2 no longer knows answers aborted", async () => {
    const bucket = new FakeBucket();
    bucket.resumeMultipartUpload = (() => ({
      abort: () => Promise.reject(new Error("10024: NoSuchUpload")),
    })) as unknown as FakeBucket["resumeMultipartUpload"];
    expect(
      await abortMultipart(envWith(bucket), { key: SOURCE, uploadId: "u" })
    ).toEqual({ aborted: true });

    const other = new Error("r2 down");
    bucket.resumeMultipartUpload = (() => ({
      abort: () => Promise.reject(other),
    })) as unknown as FakeBucket["resumeMultipartUpload"];
    await expect(
      abortMultipart(envWith(bucket), { key: SOURCE, uploadId: "u" })
    ).rejects.toBe(other);
  });
});
