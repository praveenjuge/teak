import { describe, expect, mock, spyOn, test } from "bun:test";
import { type FilesOpsEnv, handleInternalOp } from "../ops";
import { handleOp, opCall } from "../test/opsHarness";
import { FakeBucket } from "../test/testsupport";

const result = { tags: ["design", "systems"], summary: "A useful resource." };
const env = (run: NonNullable<FilesOpsEnv["AI"]>["run"]): FilesOpsEnv => ({
  BUCKET: new FakeBucket() as never,
  FILES_SIGNING_SECRET: "test-secret",
  AI: { run },
});

describe("signed text/link metadata", () => {
  test("routes Workers AI through the configured gateway without logs or cache", async () => {
    const run = mock(() =>
      Promise.resolve({
        choices: [{ message: { content: JSON.stringify(result) } }],
      })
    );
    const response = await handleOp(
      opCall("generate-text-metadata", { prompt: "A note" }),
      { ...env(run), AI_GATEWAY_ID: "teak-files" }
    );
    expect(response.status).toBe(200);
    expect(run.mock.calls[0][2]).toEqual({
      gateway: { collectLog: false, id: "teak-files", skipCache: true },
    });
  });
  test("does not run AI for unsigned requests", async () => {
    const run = mock(async () => result);
    const response = await handleInternalOp(
      new Request("https://files.teakvault.com/__ops/v1", {
        method: "POST",
        body: "{}",
      }),
      env(run)
    );
    expect(response.status).toBe(401);
    expect(run).toHaveBeenCalledTimes(0);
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
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain(prompt);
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
    expect((await response.json()).data).toEqual({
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
    const envelope = await response.json();
    expect(envelope.error.aiFacts).toEqual({
      validationRetryCount: 2,
      usage: { inputTokens: 24, outputTokens: 6 },
    });
    expect(JSON.stringify(envelope)).not.toContain("Private text");
  });
});
