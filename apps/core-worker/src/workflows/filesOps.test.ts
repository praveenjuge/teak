import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { FilesOpsEnv } from "../ops";
import { FilesOpError } from "../protocol";
import { FakeBucket } from "../test/testsupport";
import { callFilesOp, filesOp } from "./filesOps";

const env = () =>
  ({
    BUCKET: new FakeBucket() as unknown as R2Bucket,
  }) as unknown as FilesOpsEnv;

describe("filesOp", () => {
  test("a missing object declines, as an Effect and as a Promise", async () => {
    const spec = {
      op: "finalize-upload" as const,
      params: {
        destinationKey: "users/u1/cards/stored/file/a.txt",
        sourceKey: "users/u1/cards/pending/file/a.txt",
      },
    };
    const declined = { code: "NOT_FOUND", kind: "declined" };
    expect(await Effect.runPromise(filesOp(env(), spec))).toMatchObject(
      declined
    );
    expect(await callFilesOp(env(), spec)).toMatchObject(declined);
  });

  test("bad input fails with a FilesOpError the step can catch by tag", async () => {
    const code = await Effect.runPromise(
      filesOp(env(), {
        op: "finalize-upload",
        params: { destinationKey: "nope", sourceKey: "nope" },
      }).pipe(
        Effect.as("ok"),
        Effect.catchTag("FilesOpError", (error) => Effect.succeed(error.code))
      )
    );
    expect(code).toBe("INVALID_INPUT");
    await expect(
      callFilesOp(env(), {
        op: "finalize-upload",
        params: { destinationKey: "nope", sourceKey: "nope" },
      })
    ).rejects.toBeInstanceOf(FilesOpError);
  });
});
