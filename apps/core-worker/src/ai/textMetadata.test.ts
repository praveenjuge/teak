import { describe, expect, mock, spyOn, test } from "bun:test";
import type { FilesOpsEnv } from "../ops";
import { handleOp, opCall } from "../test/opsHarness";
import { FakeBucket } from "../test/testsupport";

const result = { tags: ["design", "systems"], summary: "A useful resource." };
const env = (run: NonNullable<FilesOpsEnv["AI"]>["run"]): FilesOpsEnv => ({
  BUCKET: new FakeBucket() as never,
  FILES_SIGNING_SECRET: "test-secret",
  AI: { run },
});

describe("signed text/link metadata", () => {
  test("routes Workers AI through the configured gateway, tagged, without logs or cache", async () => {
    const run = mock(() =>
      Promise.resolve({
        choices: [{ message: { content: JSON.stringify(result) } }],
      })
    );
    const response = await handleOp(
      opCall("generate-text-metadata", { prompt: "A note" }),
      { ...env(run), AI_GATEWAY_ID: "teak-files" }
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
  });
  test("tags a gateway call with the user it is for", async () => {
    const run = mock(() =>
      Promise.resolve({
        choices: [{ message: { content: JSON.stringify(result) } }],
      })
    );
    await handleOp(
      opCall("generate-text-metadata", {
        prompt: "A note",
        aiUsage: { userId: "teak_u1" },
      }),
      { ...env(run), AI_GATEWAY_ID: "teak-files" }
    );
    expect(run.mock.calls[0][2]?.gateway.metadata).toEqual({
      functionId: "teak.ai.metadata.text",
      userId: "teak_u1",
    });
  });
  test("a provider failure keeps the prompt out of the response and the logs", async () => {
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
    try {
      const response = await handleOp(
        opCall("generate-text-metadata", { prompt }),
        env(run)
      );
      expect(response.outcome).toBe("INTERNAL");
      expect(JSON.stringify(response.body)).not.toContain(prompt);
      expect(logged.length).toBeGreaterThan(0);
      expect(JSON.stringify(logged)).not.toContain(prompt);
    } finally {
      consoleError.mockRestore();
    }
  });
  test("reports summed usage across validation retries without content diagnostics", async () => {
    const run = mock()
      .mockResolvedValueOnce({
        response: "malformed",
        usage: { prompt_tokens: 8, completion_tokens: 2 },
      })
      .mockResolvedValueOnce({
        response: JSON.stringify(result),
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    const response = await handleOp(
      opCall("generate-text-metadata", { prompt: "Private text" }),
      env(run)
    );
    expect(response.body.data).toEqual({
      ...result,
      validationRetryCount: 1,
      usage: { inputTokens: 18, outputTokens: 7 },
    });
  });
  test("reports validation retries and usage on exhausted output", async () => {
    const run = mock().mockResolvedValue({
      response: "malformed",
      usage: { prompt_tokens: 8, completion_tokens: 2 },
    });
    const response = await handleOp(
      opCall("generate-text-metadata", { prompt: "Private text" }),
      env(run)
    );
    const envelope = response.body;
    expect(envelope.error.aiFacts).toEqual({
      validationRetryCount: 2,
      usage: { inputTokens: 24, outputTokens: 6 },
    });
    expect(JSON.stringify(envelope)).not.toContain("Private text");
  });
  test("keeps the user tag on a validation retry", async () => {
    const run = mock()
      .mockResolvedValueOnce({ response: "malformed" })
      .mockResolvedValueOnce({ response: JSON.stringify(result) });
    const response = await handleOp(
      opCall("generate-text-metadata", {
        prompt: "A note",
        aiUsage: { userId: "teak_u1" },
      }),
      { ...env(run), AI_GATEWAY_ID: "teak-files" }
    );
    expect(response.outcome).toBe("ok");
    expect(run.mock.calls).toHaveLength(2);
    expect(run.mock.calls[1][2]?.gateway.metadata).toEqual({
      functionId: "teak.ai.metadata.text",
      userId: "teak_u1",
    });
  });
  test("retries a schema validation error Workers AI throws", async () => {
    const run = mock()
      .mockRejectedValueOnce(new Error("Failed to validate JSON"))
      .mockResolvedValueOnce({ response: JSON.stringify(result) });
    const response = await handleOp(
      opCall("generate-link-metadata", { prompt: "A link" }),
      env(run)
    );
    expect(response.outcome).toBe("ok");
    expect(response.body.data).toEqual({ ...result, validationRetryCount: 1 });
  });
  test("answers AI_CAPACITY with its facts when Workers AI is busy", async () => {
    const run = mock(() =>
      Promise.reject(Object.assign(new Error("busy"), { code: 3040 }))
    );
    const response = await handleOp(
      opCall("generate-text-metadata", { prompt: "A note" }),
      env(run)
    );
    expect(response.outcome).toBe("AI_CAPACITY");
    expect(response.body.error.aiFacts).toEqual({ validationRetryCount: 0 });
  });
  test("refuses params it doesn't take", async () => {
    const run = mock();
    const response = await handleOp(
      opCall("generate-text-metadata", { prompt: "A note", extra: 1 }),
      env(run)
    );
    expect(response.outcome).toBe("INVALID_INPUT");
    expect(run).not.toHaveBeenCalled();
  });
});
