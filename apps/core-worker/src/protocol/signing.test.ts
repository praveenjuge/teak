import { describe, expect, test } from "bun:test";
import {
  isSameUserNamespace,
  isValidObjectKey,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failed, failureText } from "../test/effects";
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
  multipartPartUrlCheck,
  signMultipartPartUrl,
  signUploadUrl,
  uploadUrlCheck,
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
  it.live("binds the type and size it was signed with", () =>
    Effect.gen(function* () {
      const { url } = yield* signUploadUrl(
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
        yield* uploadUrlCheck(SECRET, new URL(url), "text/plain", NOW)
      ).toEqual({ contentType: "image/png", key: KEY, ok: true, size: 9 });
      const forged = new URL(url);
      forged.searchParams.set("sz", "10");
      expect(
        yield* uploadUrlCheck(SECRET, forged, "image/png", NOW)
      ).toMatchObject({ code: "AUTH_INVALID", ok: false, status: 403 });
    })
  );

  it.live("an unbound type takes the request's own", () =>
    Effect.gen(function* () {
      const { url } = yield* signUploadUrl(
        { base: BASE, contentType: null, key: KEY, secret: SECRET },
        NOW
      );
      expect(
        yield* uploadUrlCheck(SECRET, new URL(url), "Image/JPEG; q=1", NOW)
      ).toMatchObject({ contentType: "image/jpeg", ok: true, size: null });
      expect(
        yield* uploadUrlCheck(SECRET, new URL(url), null, NOW)
      ).toMatchObject({ code: "INVALID_INPUT", status: 400 });
    })
  );

  it.live("reads a request type as type/subtype, ignoring its parameters", () =>
    Effect.gen(function* () {
      const { url } = yield* signUploadUrl(
        { base: BASE, contentType: null, key: KEY, secret: SECRET },
        NOW
      );
      const verdict = (type: string) =>
        Effect.gen(function* () {
          return (yield* uploadUrlCheck(SECRET, new URL(url), type, NOW)).ok;
        });
      expect(yield* verdict("text/plain")).toBe(true);
      expect(yield* verdict("text/plain ;charset=utf-8")).toBe(true);
      expect(yield* verdict("Text/Plain; a=1\nb=2")).toBe(true);
      expect(yield* verdict("text")).toBe(false);
      expect(yield* verdict("te xt/plain")).toBe(false);
      expect(yield* verdict("text/pl@in")).toBe(false);
      expect(yield* verdict(`text/${"a".repeat(260)}`)).toBe(false);
    })
  );

  it.live(
    "refuses keys outside the user and export roots, and long lives",
    () =>
      Effect.gen(function* () {
        const { url } = yield* signUploadUrl(
          {
            base: BASE,
            contentType: null,
            key: "secrets/x",
            secret: SECRET,
          },
          NOW
        );
        expect(
          yield* uploadUrlCheck(SECRET, new URL(url), "text/plain", NOW)
        ).toMatchObject({ code: "INVALID_INPUT", status: 400 });
        expect(
          yield* failureText(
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
          )
        ).toContain("invalid_upload_ttl");
      })
  );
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

  it.live("the Worker accepts what the backend signs", () =>
    Effect.gen(function* () {
      const url = yield* part({ partNumber: 3 });
      expect(yield* multipartPartUrlCheck(SECRET, new URL(url), NOW)).toEqual({
        key: KEY,
        ok: true,
        partNumber: 3,
        size: null,
        uploadId: "up/1",
      });
    })
  );

  it.live("the backend and the Worker share the part and lifetime limits", () =>
    Effect.gen(function* () {
      expect(
        yield* failureText(part({ partNumber: FILES_MULTIPART_MAX_PARTS + 1 }))
      ).toContain("invalid_multipart_capability");
      expect(
        yield* failureText(
          part({ ttlSeconds: FILES_MULTIPART_URL_MAX_TTL_SECONDS + 1 })
        )
      ).toContain("invalid_multipart_capability");
      const sized = yield* part({
        size: 64 * 1024 * 1024,
        ttlSeconds: FILES_MULTIPART_SIZED_URL_MAX_TTL_SECONDS,
      });
      expect(
        yield* multipartPartUrlCheck(SECRET, new URL(sized), NOW)
      ).toMatchObject({ ok: true, size: 64 * 1024 * 1024 });
    })
  );

  it.live("refuses a part number past the limit even when signed", () =>
    Effect.gen(function* () {
      const url = new URL(yield* part({ partNumber: 1 }));
      url.pathname = url.pathname.replace(/\/1$/u, "/101");
      expect(yield* multipartPartUrlCheck(SECRET, url, NOW)).toMatchObject({
        ok: false,
        status: 403,
      });
    })
  );
});

describe("op outcomes", () => {
  const fail = (code: FilesErrorCode, detail: string) => () =>
    Promise.reject(new FilesOpError({ code, detail, retryable: false }));

  it.live("reads a result, a decline and a failure", () =>
    Effect.gen(function* () {
      expect(yield* filesOpOutcome(() => Promise.resolve({ a: 1 }))).toEqual({
        data: { a: 1 },
        kind: "ok",
      });
      expect(yield* filesOpOutcome(fail("NOT_FOUND", "gone"))).toEqual({
        code: "NOT_FOUND",
        kind: "declined",
        message: "gone",
      });
      expect(
        yield* filesOpOutcome(fail("CONFLICT", "changed"), ["CONFLICT"])
      ).toMatchObject({ kind: "declined" });
      expect(
        yield* failureText(filesOpOutcome(fail("CONFLICT", "changed")))
      ).toContain("CONFLICT: changed");
    })
  );

  it.live("a failure that crossed RPC keeps its fields, not its class", () =>
    Effect.gen(function* () {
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
      expect(
        yield* failed(filesOpOutcome(() => Promise.reject(crossed)))
      ).toBeInstanceOf(FilesOpError);
      expect(
        yield* failureText(
          filesOpOutcome(() => Promise.reject(new Error("socket closed")))
        )
      ).toContain("socket closed");
    })
  );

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
