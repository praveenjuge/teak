import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { FilesOpError, opOutcome } from "./outcome";

const failure = (code: FilesOpError["code"], detail?: string) =>
  new FilesOpError({ code, detail, retryable: false });

describe("FilesOpError on Effect", () => {
  test("is a tagged error that keeps its name, message and fields", () => {
    const error = failure("CONFLICT", "source_changed");
    expect(error._tag).toBe("FilesOpError");
    expect(error.name).toBe("FilesOpError");
    expect(error.message).toBe("CONFLICT: source_changed");
    expect(error.detail).toBe("source_changed");
    expect(error).toBeInstanceOf(Error);
    expect(failure("NOT_FOUND").message).toBe("NOT_FOUND");
    expect(failure("NOT_FOUND").detail).toBe("NOT_FOUND");
  });

  test("opOutcome answers ok, declines a decline code, and keeps other failures", async () => {
    expect(await Effect.runPromise(opOutcome(Effect.succeed(1)))).toEqual({
      data: 1,
      kind: "ok",
    });
    expect(
      await Effect.runPromise(
        opOutcome(Effect.fail(failure("NOT_FOUND", "gone")))
      )
    ).toEqual({ code: "NOT_FOUND", kind: "declined", message: "gone" });
    expect(
      await Effect.runPromise(
        opOutcome(Effect.fail(failure("CONFLICT", "changed")), ["CONFLICT"])
      )
    ).toMatchObject({ code: "CONFLICT", kind: "declined" });
    const kept = await Effect.runPromise(
      Effect.flip(opOutcome(Effect.fail(failure("CONFLICT", "changed"))))
    );
    expect(kept).toBeInstanceOf(FilesOpError);
    const handled = await Effect.runPromise(
      opOutcome(Effect.fail(failure("INTERNAL"))).pipe(
        Effect.catchTag("FilesOpError", (error) => Effect.succeed(error.code))
      )
    );
    expect(handled).toBe("INTERNAL");
  });
});
