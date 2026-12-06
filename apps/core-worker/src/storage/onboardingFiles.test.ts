import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runOp } from "../test/opsHarness";
import { FakeBucket } from "../test/testsupport";

const SECRET = "test-secret";
const ASSETS_DIR = join(import.meta.dir, "../../assets");
const PREFIX = "users/1l7d0vx/cards/stored";

// The assets server answers by path alone, like env.ASSETS.
const assetsFromDisk = (): Fetcher =>
  ({
    fetch: async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input));
      try {
        return new Response(await readFile(join(ASSETS_DIR, pathname)));
      } catch {
        return new Response("Not Found", { status: 404 });
      }
    },
  }) as unknown as Fetcher;

const sendOp = async (
  bucket: FakeBucket,
  params: unknown,
  assets: Fetcher | undefined = assetsFromDisk()
) => {
  const { body, outcome } = await runOp(
    { ASSETS: assets, BUCKET: bucket as never, FILES_SIGNING_SECRET: SECRET },
    "store-onboarding-files",
    params as Record<string, unknown>
  );
  return {
    body: body as {
      data?: { cards: Record<string, unknown>[] };
      error?: { code: string };
    },
    outcome,
  };
};

const AUDIO = {
  onboarding: "audio",
  files: [
    {
      contentType: "audio/mp4",
      key: `${PREFIX}/file/c-Brand-refresh-voice-memo.m4a`,
      source: "brand-refresh-voice-memo.m4a",
    },
  ],
};

describe("the store-onboarding-files op", () => {
  test.each([
    ["a source outside the folder", { source: "../README.md" }],
    ["a nested source", { source: "onboarding/coral-lily.webp" }],
    ["a key outside the user roots", { key: "secrets/coral-lily.webp" }],
  ])("refuses %s and writes nothing", async (_name, change) => {
    const bucket = new FakeBucket();
    const file = { ...AUDIO.files[0]!, ...change };

    const { body, outcome } = await sendOp(bucket, {
      cards: [{ onboarding: "audio", files: [file] }],
    });

    expect(outcome).toBe("INVALID_INPUT");
    expect(body.error?.code).toBe("INVALID_INPUT");
    expect(bucket.puts).toEqual([]);
  });
});
