import { setSystemTime } from "bun:test";
import { createHmac } from "node:crypto";
import {
  buildFileSigningPayload,
  FILES_SIGNED_URL_MIN_VALIDITY_SECONDS,
} from "@teak/shared/files/storage";
import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { buildImageSigningPayload } from "../../protocol";
import { IMAGE_URL_MAX_TTL_SECONDS } from "../../images/imageTransform";
import { failureText } from "../../test/effects";
import type { ReadEnv } from "../reads/context";
import {
  bucketedSignatureExpiry,
  downloadUrl,
  imageUrl,
  objectUrl,
} from "./fileUrls";

// Signed file links: the same signature over the same payload, the type
// and disposition a file opens with, one expiry for each window, and no link
// for a key outside the deployment's namespace.

const SECRET = "test-signing-secret";
const BASE = "https://files.example.test";
const env: ReadEnv = {
  WORKOS_CLIENT_ID: "client_test",
  FILES_BASE: `${BASE}/`,
  FILES_SIGNING_SECRET: SECRET,
  R2_KEY_PREFIX: "dev/",
};
const KEY = "dev/users/u1/cards/c1/photo.png";
const WINDOW = 23 * 60 * 60;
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
  it.live("sign a file with the type and disposition it opens with", () =>
    Effect.gen(function* () {
      setSystemTime(new Date(NOW));
      const url = new URL((yield* objectUrl(env, KEY, "photo.png")) ?? "");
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
    })
  );

  it.live("sign a bare object without a type or disposition", () =>
    Effect.gen(function* () {
      setSystemTime(new Date(NOW));
      const url = new URL((yield* objectUrl(env, KEY)) ?? "");
      expect(url.searchParams.get("ct")).toBeNull();
      expect(url.searchParams.get("cd")).toBeNull();
      expect(url.searchParams.get("sig")).toBe(
        hmac(buildFileSigningPayload({ key: KEY, exp: EXP }))
      );
    })
  );

  it.live("sign a download that saves under the file's name", () =>
    Effect.gen(function* () {
      setSystemTime(new Date(NOW));
      const url = new URL(
        (yield* downloadUrl(env, KEY, "my photo's.png")) ?? ""
      );
      expect(url.searchParams.get("cd")).toBe(
        "attachment; filename*=UTF-8''my%20photo%27s.png"
      );
      expect(url.searchParams.get("ct")).toBe("image/png");
    })
  );

  it.live("sign an image rendition", () =>
    Effect.gen(function* () {
      setSystemTime(new Date(NOW));
      const url = new URL((yield* imageUrl(env, KEY, "grid")) ?? "");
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
    })
  );

  it("keep one expiry for a whole window", () => {
    const start = NOW / 1000 - 1;
    const expiry = bucketedSignatureExpiry(start);
    expect(bucketedSignatureExpiry(start + WINDOW - 1)).toBe(expiry);
    expect(bucketedSignatureExpiry(start + WINDOW)).toBe(expiry + WINDOW);
    expect(String(bucketedSignatureExpiry(NOW / 1000))).toBe(EXP);
  });

  it("change links once a day at most, within what an image link may last", () => {
    const start = NOW / 1000 - 1;
    expect(bucketedSignatureExpiry(start + 22 * 60 * 60)).toBe(
      bucketedSignatureExpiry(start)
    );
    expect(bucketedSignatureExpiry(start) - start).toBeLessThan(
      IMAGE_URL_MAX_TTL_SECONDS
    );
  });

  it.live("give no link for a key outside the namespace", () =>
    Effect.gen(function* () {
      const outside = "users/u1/cards/c1/photo.png";
      expect(yield* objectUrl(env, outside)).toBeNull();
      expect(yield* objectUrl(env, undefined)).toBeNull();
      expect(yield* imageUrl(env, outside, "grid")).toBeNull();
      expect(yield* downloadUrl(env, outside, "x.png")).toBeNull();
    })
  );

  it.live("refuse to sign without the files Worker's settings", () =>
    Effect.gen(function* () {
      expect(
        yield* failureText(
          objectUrl({ ...env, FILES_SIGNING_SECRET: undefined }, KEY)
        )
      ).toContain("files_worker_not_configured");
    })
  );
});
