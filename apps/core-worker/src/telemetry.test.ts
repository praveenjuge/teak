import { afterEach, describe, expect, mock, test } from "bun:test";
import worker, { type Env } from "./index";
import type { FilesOpsEnv } from "./ops";
import { handleOp, opCall, TEST_SECRET as SECRET } from "./test/opsHarness";
import { withObjectGates } from "./test/testsupport";

const finalizeCall = (sourceKey: string) =>
  opCall("finalize-upload", {
    destinationKey: "users/9f8a/cards/c123/file/final.png",
    sourceKey,
  });

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const failingOp = async (token?: string) => {
  const sent: unknown[] = [];
  const posthog = mock((_url: string, init: RequestInit) => {
    sent.push(...JSON.parse(String(init.body)).batch);
    return Promise.resolve(Response.json({ status: 1 }));
  });
  globalThis.fetch = posthog as unknown as typeof fetch;
  const pending: Promise<unknown>[] = [];
  const env_ = withObjectGates({
    BUCKET: { get: () => Promise.reject(new Error("r2_unavailable")) },
    FILES_SIGNING_SECRET: SECRET,
    // A test fixture value ("phc_test" or none), not a real token.
    // nosemgrep: codacy.yaml.security.hard-coded-tokens
    POSTHOG_PROJECT_TOKEN: token,
  }) as unknown as FilesOpsEnv;
  const response = await handleOp(
    finalizeCall("users/9f8a/cards/c123/file/photo.png"),
    env_,
    { waitUntil: (promise: Promise<unknown>) => pending.push(promise) }
  );
  await Promise.all(pending);
  return { posthog, response, sent };
};

describe("core worker error reporting", () => {
  test("reports unexpected op failures before throwing INTERNAL", async () => {
    const { response, sent } = await failingOp("phc_test");
    expect(response.outcome).toBe("INTERNAL");
    expect(response.body).toMatchObject({
      error: { code: "INTERNAL", retryable: true },
      ok: false,
    });
    expect(sent).toMatchObject([
      {
        event: "$exception",
        properties: {
          $lib: "teak-files-worker",
          "card.id": "c123",
          "files.op": "finalize-upload",
          "object.role": "file",
        },
      },
    ]);
  });

  test("sends nothing without a project token", async () => {
    const { posthog, response } = await failingOp();
    expect(response.outcome).toBe("INTERNAL");
    expect(posthog).not.toHaveBeenCalled();
  });

  test("expected op rejections stay unreported", async () => {
    const env_ = withObjectGates({
      BUCKET: { get: () => Promise.resolve(null) },
      FILES_SIGNING_SECRET: SECRET,
    }) as unknown as FilesOpsEnv;
    const response = await handleOp(
      finalizeCall("users/9f8a/cards/c123/file/gone.png"),
      env_
    );
    expect(response.outcome).toBe("NOT_FOUND");
    expect(response.body).toMatchObject({
      error: { code: "NOT_FOUND", retryable: false },
      ok: false,
    });
  });

  test("a request answered with a 5xx is reported, one a client got wrong isn't", async () => {
    const sent: { properties: Record<string, unknown> }[] = [];
    globalThis.fetch = mock((_url: string, init: RequestInit) => {
      sent.push(...JSON.parse(String(init.body)).batch);
      return Promise.resolve(Response.json({ status: 1 }));
    }) as unknown as typeof fetch;
    // No object gate: storage answers 503 instead of throwing.
    const env_ = {
      BUCKET: {},
      FILES_SIGNING_SECRET: SECRET,
      // nosemgrep: codacy.yaml.security.hard-coded-tokens
      POSTHOG_PROJECT_TOKEN: "phc_test",
    } as unknown as Env;
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    } as unknown as ExecutionContext;

    const unsigned = await worker.fetch(
      new Request("https://files.teakvault.com/users/u1/cards/c9/file/x.png"),
      withObjectGates(env_) as Env,
      ctx
    );
    const failed = await worker.fetch(
      new Request("https://files.teakvault.com/users/u1/cards/c9/file/x.png", {
        headers: { "cf-ray": "8f00ray-SIN" },
      }),
      env_,
      ctx
    );
    await Promise.all(pending);

    expect([unsigned.status, failed.status]).toEqual([401, 503]);
    expect(sent).toMatchObject([
      {
        event: "$exception",
        properties: {
          $exception_fingerprint: "http-503-GET-/users/u1/cards",
          $exception_list: [{ type: "HttpServerError", value: "HTTP 503" }],
          "cf.ray": "8f00ray-SIN",
          "http.method": "GET",
          "http.path": "/users/u1/cards/c9/file/x.png",
          "http.status": 503,
        },
      },
    ]);
  });
});
