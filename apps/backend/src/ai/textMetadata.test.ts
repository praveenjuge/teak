import { mock, spyOn } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FilesOpsEnv } from "../ops/ops";
import { handleOp, opCall } from "../test/opsHarness";
import { FakeBucket } from "../test/testsupport";

const result = { tags: ["design", "systems"], summary: "A useful resource." };
const env = (run: NonNullable<FilesOpsEnv["AI"]>["run"]): FilesOpsEnv => ({
  BUCKET: new FakeBucket() as never,
  FILES_SIGNING_SECRET: "test-secret",
  AI: { run },
});

describe("signed text/link metadata", () => {
  it.live(
    "routes Workers AI through the configured gateway, tagged, without logs or cache",
    () =>
      Effect.gen(function* () {
        const run = mock(() =>
          Promise.resolve({
            choices: [{ message: { content: JSON.stringify(result) } }],
          })
        );
        const response = yield* Effect.promise(() =>
          handleOp(opCall("generate-text-metadata", { prompt: "A note" }), {
            ...env(run),
            AI_GATEWAY_ID: "teak-files",
          })
        );
        expect(response.outcome).toBe("ok");
        expect(run.mock.calls[0][2]).toEqual({
          gateway: {
            collectLog: false,
            id: "teak-files",
            metadata: { functionId: "teak.ai.metadata.text" },
            skipCache: true,
          },
        });
      })
  );
  it.live("tags a gateway call with the user it is for", () =>
    Effect.gen(function* () {
      const run = mock(() =>
        Promise.resolve({
          choices: [{ message: { content: JSON.stringify(result) } }],
        })
      );
      yield* Effect.promise(() =>
        handleOp(
          opCall("generate-text-metadata", {
            prompt: "A note",
            aiUsage: { userId: "teak_u1" },
          }),
          { ...env(run), AI_GATEWAY_ID: "teak-files" }
        )
      );
      expect(run.mock.calls[0][2]?.gateway.metadata).toEqual({
        functionId: "teak.ai.metadata.text",
        userId: "teak_u1",
      });
    })
  );
  it.live(
    "a provider failure keeps the prompt out of the response and the logs",
    () =>
      Effect.gen(function* () {
        const prompt = "Private diary entry 7c1d";
        const run = mock(() =>
          Promise.reject(new Error(`Bad request: {"content":"${prompt}"}`))
        );
        const logged: unknown[] = [];
        const consoleError = spyOn(console, "error").mockImplementation(
          (...args: unknown[]) => {
            logged.push(args);
          }
        );
        yield* Effect.gen(function* () {
          const response = yield* Effect.promise(() =>
            handleOp(opCall("generate-text-metadata", { prompt }), env(run))
          );
          expect(response.outcome).toBe("INTERNAL");
          expect(JSON.stringify(response.body)).not.toContain(prompt);
          expect(logged.length).toBeGreaterThan(0);
          expect(JSON.stringify(logged)).not.toContain(prompt);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              consoleError.mockRestore();
            })
          )
        );
      })
  );
  it.live(
    "reports summed usage across validation retries without content diagnostics",
    () =>
      Effect.gen(function* () {
        const run = mock()
          .mockResolvedValueOnce({
            response: "malformed",
            usage: { prompt_tokens: 8, completion_tokens: 2 },
          })
          .mockResolvedValueOnce({
            response: JSON.stringify(result),
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          });
        const response = yield* Effect.promise(() =>
          handleOp(
            opCall("generate-text-metadata", { prompt: "Private text" }),
            env(run)
          )
        );
        expect(response.body.data).toEqual({
          ...result,
          validationRetryCount: 1,
          usage: { inputTokens: 18, outputTokens: 7 },
        });
      })
  );
  it.live("reports validation retries and usage on exhausted output", () =>
    Effect.gen(function* () {
      const run = mock().mockResolvedValue({
        response: "malformed",
        usage: { prompt_tokens: 8, completion_tokens: 2 },
      });
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("generate-text-metadata", { prompt: "Private text" }),
          env(run)
        )
      );
      const envelope = response.body;
      expect(envelope.error.aiFacts).toEqual({
        validationRetryCount: 2,
        usage: { inputTokens: 24, outputTokens: 6 },
      });
      expect(JSON.stringify(envelope)).not.toContain("Private text");
    })
  );
  it.live("keeps the user tag on a validation retry", () =>
    Effect.gen(function* () {
      const run = mock()
        .mockResolvedValueOnce({ response: "malformed" })
        .mockResolvedValueOnce({ response: JSON.stringify(result) });
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("generate-text-metadata", {
            prompt: "A note",
            aiUsage: { userId: "teak_u1" },
          }),
          { ...env(run), AI_GATEWAY_ID: "teak-files" }
        )
      );
      expect(response.outcome).toBe("ok");
      expect(run.mock.calls).toHaveLength(2);
      expect(run.mock.calls[1][2]?.gateway.metadata).toEqual({
        functionId: "teak.ai.metadata.text",
        userId: "teak_u1",
      });
    })
  );
  it.live("retries a schema validation error Workers AI throws", () =>
    Effect.gen(function* () {
      const run = mock()
        .mockRejectedValueOnce(new Error("Failed to validate JSON"))
        .mockResolvedValueOnce({ response: JSON.stringify(result) });
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("generate-link-metadata", { prompt: "A link" }),
          env(run)
        )
      );
      expect(response.outcome).toBe("ok");
      expect(response.body.data).toEqual({
        ...result,
        validationRetryCount: 1,
      });
    })
  );
  it.live("answers AI_CAPACITY with its facts when Workers AI is busy", () =>
    Effect.gen(function* () {
      const run = mock(() =>
        Promise.reject(Object.assign(new Error("busy"), { code: 3040 }))
      );
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("generate-text-metadata", { prompt: "A note" }),
          env(run)
        )
      );
      expect(response.outcome).toBe("AI_CAPACITY");
      expect(response.body.error.aiFacts).toEqual({ validationRetryCount: 0 });
    })
  );
  it.live("refuses params it doesn't take", () =>
    Effect.gen(function* () {
      const run = mock();
      const response = yield* Effect.promise(() =>
        handleOp(
          opCall("generate-text-metadata", { prompt: "A note", extra: 1 }),
          env(run)
        )
      );
      expect(response.outcome).toBe("INVALID_INPUT");
      expect(run).not.toHaveBeenCalled();
    })
  );
});
