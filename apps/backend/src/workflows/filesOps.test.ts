import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FilesOpsEnv } from "../ops/ops";
import { FakeBucket } from "../test/testsupport";
import { filesOp } from "./filesOps";

const env = () =>
  ({
    BUCKET: new FakeBucket() as unknown as R2Bucket,
  }) as unknown as FilesOpsEnv;

describe("filesOp", () => {
  it.live("a missing object declines", () =>
    Effect.gen(function* () {
      expect(
        yield* filesOp(env(), {
          op: "finalize-upload",
          params: {
            destinationKey: "users/u1/cards/stored/file/a.txt",
            sourceKey: "users/u1/cards/pending/file/a.txt",
          },
        })
      ).toMatchObject({ code: "NOT_FOUND", kind: "declined" });
    })
  );

  it.live("bad input fails with a FilesOpError the step can catch by tag", () =>
    Effect.gen(function* () {
      const code = yield* filesOp(env(), {
        op: "finalize-upload",
        params: { destinationKey: "nope", sourceKey: "nope" },
      }).pipe(
        Effect.as("ok"),
        Effect.catchTag("FilesOpError", (error) => Effect.succeed(error.code))
      );
      expect(code).toBe("INVALID_INPUT");
    })
  );
});
