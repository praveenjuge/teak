import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildFilesOpSigningPayload,
  FILES_PROTOCOL_VERSION,
  hmacSha256Hex,
  sha256Hex,
} from "@teak/files-protocol";
import { type FilesOpsEnv, handleInternalOp } from "../ops";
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
  const body = JSON.stringify({
    op: "store-onboarding-files",
    params,
    version: FILES_PROTOCOL_VERSION,
  });
  const requestId = crypto.randomUUID();
  const expiresAt = String(Math.floor(Date.now() / 1000) + 600);
  const response = await handleInternalOp(
    new Request("https://files.teakvault.com/__ops/v1", {
      body,
      headers: {
        "x-teak-expires-at": expiresAt,
        "x-teak-request-id": requestId,
        "x-teak-signature": await hmacSha256Hex(
          SECRET,
          buildFilesOpSigningPayload({
            bodySha256: await sha256Hex(body),
            expiresAt,
            requestId,
          })
        ),
      },
      method: "POST",
    }),
    {
      ASSETS: assets,
      BUCKET: bucket as never,
      FILES_SIGNING_SECRET: SECRET,
    } as FilesOpsEnv
  );
  return {
    body: (await response.json()) as {
      data?: { cards: Record<string, unknown>[] };
      error?: { code: string };
    },
    status: response.status,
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

    const { body, status } = await sendOp(bucket, {
      cards: [{ onboarding: "audio", files: [file] }],
    });

    expect(status).toBe(400);
    expect(body.error?.code).toBe("INVALID_INPUT");
    expect(bucket.puts).toEqual([]);
  });
});
