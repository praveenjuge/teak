import { describe, expect, test } from "bun:test";
import {
  isSameUserNamespace,
  isValidObjectKey,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import {
  asFilesOpError,
  checkSignedExpiry,
  FILES_MULTIPART_MAX_PARTS,
  FILES_MULTIPART_PART_PATH,
  FILES_MULTIPART_SIZED_URL_MAX_TTL_SECONDS,
  FILES_MULTIPART_URL_MAX_TTL_SECONDS,
  type FilesErrorCode,
  FilesOpError,
  filesOpErrorCode,
  filesOpOutcome,
  hexDigestsMatch,
  MULTIPART_PART_ROUTE,
  signMultipartPartUrl,
  signUploadUrl,
  verifyMultipartPartUrl,
  verifyUploadUrl,
} from "./index";

const SECRET = "test-secret";
const BASE = "https://files.example";
const NOW = 1_800_000_000;
const KEY = "users/abc/cards/c1/file/a.png";

describe("signature primitives", () => {
  test("compares hex digests whatever their case, never across lengths", () => {
    expect(hexDigestsMatch("ab12", "AB12")).toBe(true);
    expect(hexDigestsMatch("ab12", "ab13")).toBe(false);
    expect(hexDigestsMatch("ab1", "ab12")).toBe(false);
    expect(hexDigestsMatch("zz12", "zz12")).toBe(false);
  });

  test.each([
    [String(NOW + 60), 300, "valid"],
    [String(NOW + 60), null, "valid"],
    [String(NOW - 1), 300, "expired"],
    [String(NOW + 301), 300, "too_far"],
    [`${NOW + 60}.0`, 300, "malformed"],
    ["0123", 300, "malformed"],
    ["soon", 300, "malformed"],
  ] as const)("expiry %s within %p is %s", (expiresAt, ttl, expected) => {
    expect(checkSignedExpiry(expiresAt, ttl, NOW)).toBe(expected);
  });
});

describe("single-file upload URLs", () => {
  test("binds the type and size it was signed with", async () => {
    const { url } = await signUploadUrl(
      {
        base: BASE,
        contentType: "image/png",
        key: KEY,
        secret: SECRET,
        size: 9,
      },
      NOW
    );
    expect(
      await verifyUploadUrl(SECRET, new URL(url), "text/plain", NOW)
    ).toEqual({ contentType: "image/png", key: KEY, ok: true, size: 9 });
    const forged = new URL(url);
    forged.searchParams.set("sz", "10");
    expect(
      await verifyUploadUrl(SECRET, forged, "image/png", NOW)
    ).toMatchObject({ code: "AUTH_INVALID", ok: false, status: 403 });
  });

  test("an unbound type takes the request's own", async () => {
    const { url } = await signUploadUrl(
      { base: BASE, contentType: null, key: KEY, secret: SECRET },
      NOW
    );
    expect(
      await verifyUploadUrl(SECRET, new URL(url), "Image/JPEG; q=1", NOW)
    ).toMatchObject({ contentType: "image/jpeg", ok: true, size: null });
    expect(
      await verifyUploadUrl(SECRET, new URL(url), null, NOW)
    ).toMatchObject({ code: "INVALID_INPUT", status: 400 });
  });

  test("reads a request type as type/subtype, ignoring its parameters", async () => {
    const { url } = await signUploadUrl(
      { base: BASE, contentType: null, key: KEY, secret: SECRET },
      NOW
    );
    const verdict = async (type: string) =>
      (await verifyUploadUrl(SECRET, new URL(url), type, NOW)).ok;
    expect(await verdict("text/plain")).toBe(true);
    expect(await verdict("text/plain ;charset=utf-8")).toBe(true);
    expect(await verdict("Text/Plain; a=1\nb=2")).toBe(true);
    expect(await verdict("text")).toBe(false);
    expect(await verdict("te xt/plain")).toBe(false);
    expect(await verdict("text/pl@in")).toBe(false);
    expect(await verdict(`text/${"a".repeat(260)}`)).toBe(false);
  });

  test("refuses keys outside the user and export roots, and long lives", async () => {
    const { url } = await signUploadUrl(
      {
        base: BASE,
        contentType: null,
        key: "secrets/x",
        secret: SECRET,
      },
      NOW
    );
    expect(
      await verifyUploadUrl(SECRET, new URL(url), "text/plain", NOW)
    ).toMatchObject({ code: "INVALID_INPUT", status: 400 });
    await expect(
      signUploadUrl(
        {
          base: BASE,
          contentType: null,
          key: KEY,
          secret: SECRET,
          ttlSeconds: 3600,
        },
        NOW
      )
    ).rejects.toThrow("invalid_upload_ttl");
  });
});

describe("multipart part URLs", () => {
  test("the part route is the part path", () => {
    const route = MULTIPART_PART_ROUTE.exec(
      `${FILES_MULTIPART_PART_PATH}/upload%2F1/7`
    );
    expect(route?.slice(1)).toEqual(["upload%2F1", "7"]);
    expect(MULTIPART_PART_ROUTE.test(`${FILES_MULTIPART_PART_PATH}/u/x`)).toBe(
      false
    );
  });

  const part = (args: {
    partNumber?: number;
    size?: number | null;
    ttlSeconds?: number;
  }) =>
    signMultipartPartUrl(
      {
        base: BASE,
        key: KEY,
        partNumber: args.partNumber ?? 1,
        secret: SECRET,
        size: args.size ?? null,
        ttlSeconds: args.ttlSeconds,
        uploadId: "up/1",
      },
      NOW
    );

  test("the Worker accepts what the backend signs", async () => {
    const url = await part({ partNumber: 3 });
    expect(await verifyMultipartPartUrl(SECRET, new URL(url), NOW)).toEqual({
      key: KEY,
      ok: true,
      partNumber: 3,
      size: null,
      uploadId: "up/1",
    });
  });

  test("the backend and the Worker share the part and lifetime limits", async () => {
    await expect(
      part({ partNumber: FILES_MULTIPART_MAX_PARTS + 1 })
    ).rejects.toThrow("invalid_multipart_capability");
    await expect(
      part({ ttlSeconds: FILES_MULTIPART_URL_MAX_TTL_SECONDS + 1 })
    ).rejects.toThrow("invalid_multipart_capability");
    const sized = await part({
      size: 64 * 1024 * 1024,
      ttlSeconds: FILES_MULTIPART_SIZED_URL_MAX_TTL_SECONDS,
    });
    expect(
      await verifyMultipartPartUrl(SECRET, new URL(sized), NOW)
    ).toMatchObject({ ok: true, size: 64 * 1024 * 1024 });
  });

  test("refuses a part number past the limit even when signed", async () => {
    const url = new URL(await part({ partNumber: 1 }));
    url.pathname = url.pathname.replace(/\/1$/u, "/101");
    expect(await verifyMultipartPartUrl(SECRET, url, NOW)).toMatchObject({
      ok: false,
      status: 403,
    });
  });
});

describe("op outcomes", () => {
  const fail = (code: FilesErrorCode, detail: string) => () =>
    Promise.reject(new FilesOpError({ code, detail, retryable: false }));

  test("reads a result, a decline and a failure", async () => {
    expect(await filesOpOutcome(() => Promise.resolve({ a: 1 }))).toEqual({
      data: { a: 1 },
      kind: "ok",
    });
    expect(await filesOpOutcome(fail("NOT_FOUND", "gone"))).toEqual({
      code: "NOT_FOUND",
      kind: "declined",
      message: "gone",
    });
    expect(
      await filesOpOutcome(fail("CONFLICT", "changed"), ["CONFLICT"])
    ).toMatchObject({ kind: "declined" });
    await expect(filesOpOutcome(fail("CONFLICT", "changed"))).rejects.toThrow(
      "CONFLICT: changed"
    );
  });

  test("a failure that crossed RPC keeps its fields, not its class", async () => {
    // What Workers RPC hands the caller: a new Error with the thrower's own
    // serializable fields.
    const crossed = Object.assign(new Error("AI_CAPACITY: busy"), {
      aiFacts: {
        usage: { inputTokens: 3, outputTokens: 1 },
        validationRetryCount: 0,
      },
      code: "AI_CAPACITY",
      detail: "busy",
      retryable: true,
    });
    crossed.name = "FilesOpError";
    const failure = asFilesOpError(crossed);
    expect(failure).toBeInstanceOf(FilesOpError);
    expect(failure).toMatchObject({ code: "AI_CAPACITY", retryable: true });
    expect(failure?.aiFacts?.usage).toEqual({
      inputTokens: 3,
      outputTokens: 1,
    });
    await expect(
      filesOpOutcome(() => Promise.reject(crossed))
    ).rejects.toBeInstanceOf(FilesOpError);
    await expect(
      filesOpOutcome(() => Promise.reject(new Error("socket closed")))
    ).rejects.toThrow("socket closed");
  });

  test("a failure carries its code, even once only its message is left", () => {
    const failure = new FilesOpError({
      code: "AI_CAPACITY",
      detail: "busy",
      retryable: true,
    });
    expect(filesOpErrorCode(failure)).toBe("AI_CAPACITY");
    expect(filesOpErrorCode(new Error(failure.message))).toBe("AI_CAPACITY");
    expect(
      filesOpErrorCode(new Error(`NonRetryableError: ${failure.message}`))
    ).toBe("AI_CAPACITY");
    // How a run that failed before Dec 2026 recorded it.
    expect(
      filesOpErrorCode(new Error("files_worker_error:RATE_LIMITED:429:r"))
    ).toBe("RATE_LIMITED");
    expect(filesOpErrorCode(new Error("rate limit reached 429"))).toBeNull();
    expect(filesOpErrorCode(new Error("D1_ERROR: busy"))).toBeNull();
  });
});

describe("object keys", () => {
  test.each([
    ["", ""],
    ["dev", "dev/"],
    [" /dev/ ", "dev/"],
    [undefined, ""],
  ] as const)("reads R2_KEY_PREFIX %p as %p", (raw, expected) => {
    expect(parseFilesKeyPrefix(raw)).toBe(expected);
  });

  test("refuses a prefix the Worker would not serve", () => {
    expect(() => parseFilesKeyPrefix("staging/")).toThrow(
      "invalid_r2_key_prefix"
    );
  });

  test("tells one user's keys from another's in either deployment", () => {
    expect(
      isSameUserNamespace("users/abc/cards/a", "dev/users/abc/cards/b")
    ).toBe(true);
    expect(isSameUserNamespace("users/abc/cards/a", "users/abd/cards/a")).toBe(
      false
    );
    expect(isSameUserNamespace("exports/abc/a", "exports/abc/b")).toBe(false);
  });

  test("accepts keys only under known roots, without traversal", () => {
    expect(isValidObjectKey(KEY)).toBe(true);
    expect(isValidObjectKey("dev/exports/x.zip")).toBe(true);
    expect(isValidObjectKey("users/abc/../x")).toBe(false);
    expect(isValidObjectKey("users//x")).toBe(false);
    expect(isValidObjectKey("tmp/x")).toBe(false);
  });
});
