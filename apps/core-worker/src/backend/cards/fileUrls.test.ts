import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  buildFileSigningPayload,
  FILES_SIGNED_URL_MIN_VALIDITY_SECONDS,
} from "@teak/shared/files/storage";
import { Effect } from "effect";
import { buildImageSigningPayload } from "../../protocol";
import type { ReadEnv } from "../reads/context";
import {
  bucketedSignatureExpiry,
  downloadUrl,
  imageUrl,
  objectUrl,
} from "./fileUrls";

// Signed file links: the same signature over the same payload, the type
// and disposition a file opens with, one expiry for each
// 6-hour window, and no link for a key outside the deployment's namespace.

const SECRET = "test-signing-secret";
const BASE = "https://files.example.test";
const env: ReadEnv = {
  WORKOS_CLIENT_ID: "client_test",
  FILES_BASE: `${BASE}/`,
  FILES_SIGNING_SECRET: SECRET,
  R2_KEY_PREFIX: "dev/",
};
const KEY = "dev/users/u1/cards/c1/photo.png";
const WINDOW = 6 * 60 * 60;
const NOW = (Math.floor(1_792_000_000 / WINDOW) * WINDOW + 1) * 1000;
const EXP = String(
  Math.floor(NOW / 1000 / WINDOW + 1) * WINDOW +
    FILES_SIGNED_URL_MIN_VALIDITY_SECONDS
);

const hmac = (message: string) =>
  createHmac("sha256", SECRET).update(message).digest("hex");

afterEach(() => {
  setSystemTime();
});

describe("signed file links", () => {
  test("sign a file with the type and disposition it opens with", async () => {
    setSystemTime(new Date(NOW));
    const url = new URL(
      (await Effect.runPromise(objectUrl(env, KEY, "photo.png"))) ?? ""
    );
    expect(url.origin + url.pathname).toBe(`${BASE}/${KEY}`);
    expect(url.searchParams.get("exp")).toBe(EXP);
    expect(url.searchParams.get("ct")).toBe("image/png");
    expect(url.searchParams.get("cd")).toBe("inline");
    expect(url.searchParams.get("sig")).toBe(
      hmac(
        buildFileSigningPayload({
          key: KEY,
          exp: EXP,
          contentType: "image/png",
          contentDisposition: "inline",
        })
      )
    );
  });

  test("sign a bare object without a type or disposition", async () => {
    setSystemTime(new Date(NOW));
    const url = new URL((await Effect.runPromise(objectUrl(env, KEY))) ?? "");
    expect(url.searchParams.get("ct")).toBeNull();
    expect(url.searchParams.get("cd")).toBeNull();
    expect(url.searchParams.get("sig")).toBe(
      hmac(buildFileSigningPayload({ key: KEY, exp: EXP }))
    );
  });

  test("sign a download that saves under the file's name", async () => {
    setSystemTime(new Date(NOW));
    const url = new URL(
      (await Effect.runPromise(downloadUrl(env, KEY, "my photo's.png"))) ?? ""
    );
    expect(url.searchParams.get("cd")).toBe(
      "attachment; filename*=UTF-8''my%20photo%27s.png"
    );
    expect(url.searchParams.get("ct")).toBe("image/png");
  });

  test("sign an image rendition", async () => {
    setSystemTime(new Date(NOW));
    const url = new URL(
      (await Effect.runPromise(imageUrl(env, KEY, "grid"))) ?? ""
    );
    expect(url.pathname.endsWith(`/grid/${encodeURIComponent(KEY)}`)).toBe(
      true
    );
    expect(url.searchParams.get("sig")).toBe(
      hmac(
        buildImageSigningPayload({
          expiresAt: EXP,
          key: KEY,
          rendition: "grid",
        })
      )
    );
  });

  test("keep one expiry for a whole 6-hour window", () => {
    const start = NOW / 1000 - 1;
    const expiry = bucketedSignatureExpiry(start);
    expect(bucketedSignatureExpiry(start + WINDOW - 1)).toBe(expiry);
    expect(bucketedSignatureExpiry(start + WINDOW)).toBe(expiry + WINDOW);
    expect(String(bucketedSignatureExpiry(NOW / 1000))).toBe(EXP);
  });

  test("give no link for a key outside the namespace", async () => {
    const outside = "users/u1/cards/c1/photo.png";
    expect(await Effect.runPromise(objectUrl(env, outside))).toBeNull();
    expect(await Effect.runPromise(objectUrl(env, undefined))).toBeNull();
    expect(await Effect.runPromise(imageUrl(env, outside, "grid"))).toBeNull();
    expect(
      await Effect.runPromise(downloadUrl(env, outside, "x.png"))
    ).toBeNull();
  });

  test("refuse to sign without the files Worker's settings", async () => {
    await expect(
      Effect.runPromise(
        objectUrl({ ...env, FILES_SIGNING_SECRET: undefined }, KEY)
      )
    ).rejects.toThrow("files_worker_not_configured");
  });
});
