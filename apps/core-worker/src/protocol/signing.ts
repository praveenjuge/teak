import { Result } from "effect";
/**
 * The Core Worker's signed HTTP boundary: upload, multipart part and file
 * link URLs browsers use, and signed requests to its own routes. Each kind
 * has a sign function and a verify function, so the route, headers, limits
 * and expiry rules live once. HMACs run on effect/crypto's Mac over WebCrypto,
 * in Workers and Bun alike.
 */

import { isValidObjectKey } from "@teak/shared/files/storage";
import { Effect } from "effect";
import { hmacSha256Hex as hmacSha256HexEffect } from "../services/crypto";
import {
  buildMultipartPartSigningPayload,
  buildUploadSigningPayload,
  FILES_PROTOCOL_VERSION,
  FILES_UPLOAD_MAX_TTL_SECONDS,
  FILES_UPLOAD_PATH,
  type FilesErrorCode,
  type FilesErrorEnvelope,
  type FilesSuccessEnvelope,
} from "./ops";

/** Headers that carry a signed request's id, expiry and signature. */
export const SIGNED_REQUEST_HEADERS = {
  expiresAt: "x-teak-expires-at",
  requestId: "x-teak-request-id",
  signature: "x-teak-signature",
} as const;

export const FILES_MULTIPART_PART_PATH = "/__uploads/v1" as const;
/** R2 needs every part but the last to be the same size; 100 covers 100 MiB at 1 MiB. */
export const FILES_MULTIPART_MAX_PARTS = 100;
/** A part URL with no size bound is valid this long and takes this much. */
export const FILES_MULTIPART_URL_MAX_TTL_SECONDS = 60 * 60;
const FILES_MULTIPART_MAX_PART_BYTES = 16 * 1024 * 1024;
/** A part URL bound to an exact size may live a day and carry this much. */
export const FILES_MULTIPART_SIZED_URL_MAX_TTL_SECONDS = 24 * 60 * 60;
const FILES_MULTIPART_SIZED_PART_MAX_BYTES = 64 * 1024 * 1024;

/** Validity of a single-file upload URL the backend mints. */
const FILES_UPLOAD_TTL_SECONDS = 10 * 60;

/** The lowercase hex HMAC-SHA-256 of `message`, on effect/crypto's Mac. */
export const hmacSha256Hex = (
  secret: string,
  message: string
): Promise<string> => Effect.runPromise(hmacSha256HexEffect(secret, message));

export { hmacSha256Hex as hmacSha256HexEffect } from "../services/crypto";

/**
 * Compares two hex digests in time that depends only on their length. Case
 * is ignored, so an upper-case signature still matches.
 */
export const hexDigestsMatch = (given: string, expected: string): boolean => {
  if (given.length !== expected.length || !/^[0-9a-f]*$/iu.test(given)) {
    return false;
  }
  const left = given.toLowerCase();
  const right = expected.toLowerCase();
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch += (left.charCodeAt(index) - right.charCodeAt(index)) ** 2;
  }
  return mismatch === 0;
};

/** Checks a hex HMAC-SHA-256 signature over `payload`. */
export const verifyHmacHexEffect = (
  secret: string,
  payload: string,
  signature: string
): Effect.Effect<boolean> =>
  Effect.map(hmacSha256HexEffect(secret, payload), (expected) =>
    hexDigestsMatch(signature, expected)
  );

export const verifyHmacHex = (
  secret: string,
  payload: string,
  signature: string
): Promise<boolean> =>
  Effect.runPromise(verifyHmacHexEffect(secret, payload, signature));

export const nowInSeconds = (): number => Math.floor(Date.now() / 1000);

type SignedExpiry = "valid" | "malformed" | "expired" | "too_far";

/**
 * A signed request's expiry: Unix seconds written as a plain integer, not
 * past, and no further out than `maxTtlSeconds` (null: no upper bound, as
 * for long-lived file links).
 */
export const checkSignedExpiry = (
  expiresAt: string,
  maxTtlSeconds: number | null,
  nowSeconds = nowInSeconds()
): SignedExpiry => {
  const expiry = Number(expiresAt);
  if (!Number.isSafeInteger(expiry) || String(expiry) !== expiresAt) {
    return "malformed";
  }
  if (expiry < nowSeconds) {
    return "expired";
  }
  if (maxTtlSeconds !== null && expiry > nowSeconds + maxTtlSeconds) {
    return "too_far";
  }
  return "valid";
};

export type SignatureCheck =
  | { ok: true }
  | {
      code: Extract<FilesErrorCode, "AUTH_EXPIRED" | "AUTH_INVALID">;
      ok: false;
      status: 401 | 403 | 410;
    };

type SignatureFailure = Exclude<SignatureCheck, { ok: true }>;

const MISSING: SignatureFailure = {
  code: "AUTH_INVALID",
  ok: false,
  status: 401,
};
const REFUSED: SignatureFailure = {
  code: "AUTH_INVALID",
  ok: false,
  status: 403,
};
const EXPIRED: SignatureFailure = {
  code: "AUTH_EXPIRED",
  ok: false,
  status: 410,
};

const expiryCheck = (
  expiresAt: string,
  maxTtlSeconds: number | null,
  nowSeconds: number
): SignatureFailure | null => {
  const expiry = checkSignedExpiry(expiresAt, maxTtlSeconds, nowSeconds);
  if (expiry === "valid") {
    return null;
  }
  return expiry === "expired" ? EXPIRED : REFUSED;
};

/** Checks a signed request's expiry, then its HMAC over `payload`. */
export const signatureCheck = Effect.fnUntraced(function* (
  secret: string,
  fields: {
    expiresAt: string | null | undefined;
    maxTtlSeconds: number | null;
    payload: (expiresAt: string) => string;
    signature: string | null | undefined;
  },
  nowSeconds = nowInSeconds()
): Effect.fn.Return<SignatureCheck> {
  const { expiresAt, signature } = fields;
  if (!(expiresAt && signature)) {
    return MISSING;
  }
  const expiry = expiryCheck(expiresAt, fields.maxTtlSeconds, nowSeconds);
  if (expiry) {
    return expiry;
  }
  return (yield* verifyHmacHexEffect(
    secret,
    fields.payload(expiresAt),
    signature
  ))
    ? { ok: true }
    : REFUSED;
});
export const verifySignature = (
  ...args: Parameters<typeof signatureCheck>
): Promise<SignatureCheck> => Effect.runPromise(signatureCheck(...args));

export const filesErrorEnvelope = ({
  aiFacts,
  code,
  message,
  requestId,
  retryable = false,
}: {
  aiFacts?: FilesErrorEnvelope["error"]["aiFacts"];
  code: FilesErrorCode;
  message: string;
  requestId: string;
  retryable?: boolean;
}): FilesErrorEnvelope => ({
  error: {
    code,
    message,
    requestId,
    retryable,
    ...(aiFacts ? { aiFacts } : {}),
  },
  ok: false,
  version: FILES_PROTOCOL_VERSION,
});

export const filesSuccessEnvelope = <T>(
  requestId: string,
  data: T
): FilesSuccessEnvelope<T> => ({
  data,
  ok: true,
  requestId,
  version: FILES_PROTOCOL_VERSION,
});

const withoutTrailingSlash = (base: string): string => {
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") {
    end -= 1;
  }
  return base.slice(0, end);
};

export interface SignedUploadUrl {
  expiresAt: number;
  key: string;
  url: string;
}

/**
 * A PUT URL for one object. A null content type leaves it unbound (the
 * Worker stores the request's own); a null size relies on the Worker's cap.
 */
export const signUploadUrl = (
  {
    base,
    contentType,
    key,
    secret,
    size = null,
    ttlSeconds = FILES_UPLOAD_TTL_SECONDS,
  }: {
    base: string;
    contentType: string | null;
    key: string;
    secret: string;
    size?: number | null;
    ttlSeconds?: number;
  },
  nowSeconds = nowInSeconds()
): Promise<SignedUploadUrl> =>
  Effect.runPromise(
    Effect.gen(function* (): Effect.fn.Return<SignedUploadUrl> {
      if (
        !Number.isSafeInteger(ttlSeconds) ||
        ttlSeconds <= 0 ||
        ttlSeconds > FILES_UPLOAD_MAX_TTL_SECONDS
      ) {
        throw new Error("invalid_upload_ttl");
      }
      const expiresAt = nowSeconds + ttlSeconds;
      const signature = yield* hmacSha256HexEffect(
        secret,
        buildUploadSigningPayload({
          contentType: contentType ?? "",
          expiresAt: String(expiresAt),
          key,
          size,
        })
      );
      const url = new URL(
        `${withoutTrailingSlash(base)}${FILES_UPLOAD_PATH}/${encodeURIComponent(key)}`
      );
      if (contentType !== null) {
        url.searchParams.set("ct", contentType);
      }
      url.searchParams.set("exp", String(expiresAt));
      url.searchParams.set("sig", signature);
      if (size !== null) {
        url.searchParams.set("sz", String(size));
      }
      return { expiresAt, key, url: url.toString() };
    })
  );

type UploadUrlCheck =
  | { contentType: string; key: string; ok: true; size: number | null }
  | {
      code: FilesErrorCode;
      message: string;
      ok: false;
      status: 400 | 401 | 403 | 410;
    };

const MAX_CONTENT_TYPE_LENGTH = 255;
const MEDIA_TYPE =
  /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const LINE_BREAK = /[\n\r\u2028\u2029]/u;

/** `type/subtype`, optionally followed by `;` and parameters on the same line. */
const isValidContentType = (value: string): boolean => {
  if (value.length === 0 || value.length > MAX_CONTENT_TYPE_LENGTH) {
    return false;
  }
  const semicolon = value.indexOf(";");
  if (semicolon === -1) {
    return MEDIA_TYPE.test(value);
  }
  return (
    MEDIA_TYPE.test(value.slice(0, semicolon).trimEnd()) &&
    !LINE_BREAK.test(value.slice(semicolon))
  );
};

const authFailure = (check: SignatureFailure) => ({
  code: check.code,
  message: "Request authentication failed",
  ok: false as const,
  status: check.status,
});

/**
 * Checks a PUT to a signed upload URL. `requestContentType` is the request's
 * Content-Type header; the stored type is the signed one when the URL binds
 * one.
 */
export const uploadUrlCheck = (
  secret: string,
  url: URL,
  requestContentType: string | null,
  nowSeconds = nowInSeconds()
) =>
  Effect.gen(function* (): Effect.fn.Return<UploadUrlCheck> {
    let key = "";
    const keyResult = Result.try(() =>
      decodeURIComponent(url.pathname.slice(`${FILES_UPLOAD_PATH}/`.length))
    );
    if (Result.isFailure(keyResult)) {
      key = "";
    } else {
      key = keyResult.success;
    }
    if (
      !(
        url.pathname.startsWith(`${FILES_UPLOAD_PATH}/`) &&
        isValidObjectKey(key)
      )
    ) {
      return {
        code: "INVALID_INPUT",
        message: "Invalid object key",
        ok: false,
        status: 400,
      };
    }
    const expiresAt = url.searchParams.get("exp");
    const signature = url.searchParams.get("sig");
    if (!(expiresAt && signature)) {
      return authFailure(MISSING);
    }
    const fromRequest =
      requestContentType?.split(";")[0]?.trim().toLowerCase() ?? "";
    const boundContentType = url.searchParams.has("ct");
    const contentType = boundContentType
      ? url.searchParams.get("ct") || fromRequest
      : fromRequest;
    if (!isValidContentType(contentType)) {
      return {
        code: "INVALID_INPUT",
        message: "A valid Content-Type is required",
        ok: false,
        status: 400,
      };
    }
    const sizeText = url.searchParams.get("sz");
    const size = sizeText ? Number.parseInt(sizeText, 10) : null;
    const check = yield* signatureCheck(
      secret,
      {
        expiresAt,
        maxTtlSeconds: FILES_UPLOAD_MAX_TTL_SECONDS,
        payload: (exp) =>
          buildUploadSigningPayload({
            contentType: boundContentType ? contentType : "",
            expiresAt: exp,
            key,
            size,
          }),
        signature,
      },
      nowSeconds
    );
    return check.ok ? { contentType, key, ok: true, size } : authFailure(check);
  });

export const verifyUploadUrl = (...args: Parameters<typeof uploadUrlCheck>) =>
  Effect.runPromise(uploadUrlCheck(...args));

const multipartTtlLimit = (size: number | null): number =>
  size === null
    ? FILES_MULTIPART_URL_MAX_TTL_SECONDS
    : FILES_MULTIPART_SIZED_URL_MAX_TTL_SECONDS;

const isValidPartNumber = (partNumber: number): boolean =>
  Number.isSafeInteger(partNumber) &&
  partNumber >= 1 &&
  partNumber <= FILES_MULTIPART_MAX_PARTS;

const isValidPartSize = (size: number | null): boolean =>
  size === null ||
  (Number.isSafeInteger(size) &&
    size > 0 &&
    size <= FILES_MULTIPART_SIZED_PART_MAX_BYTES);

/** The most bytes one part may carry under its URL's size bound. */
export const multipartPartLimit = (size: number | null): number =>
  size ?? FILES_MULTIPART_MAX_PART_BYTES;

export const signMultipartPartUrl = (
  {
    base,
    key,
    partNumber,
    secret,
    size = null,
    uploadId,
    ttlSeconds = size === null
      ? FILES_MULTIPART_URL_MAX_TTL_SECONDS
      : FILES_MULTIPART_SIZED_URL_MAX_TTL_SECONDS,
  }: {
    base: string;
    key: string;
    partNumber: number;
    secret: string;
    size?: number | null;
    ttlSeconds?: number;
    uploadId: string;
  },
  nowSeconds = nowInSeconds()
): Promise<string> =>
  Effect.runPromise(
    Effect.gen(function* (): Effect.fn.Return<string> {
      if (
        !Number.isSafeInteger(ttlSeconds) ||
        ttlSeconds <= 0 ||
        ttlSeconds > multipartTtlLimit(size) ||
        !isValidPartNumber(partNumber) ||
        !isValidPartSize(size)
      ) {
        throw new Error("invalid_multipart_capability");
      }
      const expiresAt = String(nowSeconds + ttlSeconds);
      const signature = yield* hmacSha256HexEffect(
        secret,
        buildMultipartPartSigningPayload({
          expiresAt,
          key,
          partNumber,
          size,
          uploadId,
        })
      );
      const url = new URL(
        `${withoutTrailingSlash(base)}${FILES_MULTIPART_PART_PATH}/${encodeURIComponent(uploadId)}/${String(partNumber)}`
      );
      if (size !== null) {
        url.searchParams.set("sz", String(size));
      }
      url.searchParams.set("key", key);
      url.searchParams.set("exp", expiresAt);
      url.searchParams.set("sig", signature);
      return url.toString();
    })
  );

type MultipartPartUrlCheck =
  | {
      key: string;
      ok: true;
      partNumber: number;
      size: number | null;
      uploadId: string;
    }
  | (SignatureFailure & { message: string });

/** `FILES_MULTIPART_PART_PATH/<uploadId>/<partNumber>`; a test keeps the two in step. */
export const MULTIPART_PART_ROUTE = /^\/__uploads\/v1\/([^/]+)\/(\d+)$/u;

export const multipartPartUrlCheck = (
  secret: string,
  url: URL,
  nowSeconds = nowInSeconds()
) =>
  Effect.gen(function* (): Effect.fn.Return<MultipartPartUrlCheck> {
    const match = MULTIPART_PART_ROUTE.exec(url.pathname);
    const key = url.searchParams.get("key");
    const expiresAt = url.searchParams.get("exp");
    const signature = url.searchParams.get("sig");
    const sizeText = url.searchParams.get("sz");
    if (!(match && key && expiresAt && signature)) {
      return authFailure(MISSING);
    }
    let uploadId = "";
    const uploadIdResult = Result.try(() => decodeURIComponent(match[1]));
    if (Result.isFailure(uploadIdResult)) {
      // A malformed escape cannot name a signed upload; refused below.
    } else {
      uploadId = uploadIdResult.success;
    }
    const partNumber = Number.parseInt(match[2], 10);
    const size = sizeText === null ? null : Number(sizeText);
    const sizeMalformed =
      size !== null && (!isValidPartSize(size) || String(size) !== sizeText);
    const check = yield* signatureCheck(
      secret,
      {
        expiresAt,
        maxTtlSeconds: multipartTtlLimit(sizeMalformed ? null : size),
        payload: (exp) =>
          buildMultipartPartSigningPayload({
            expiresAt: exp,
            key,
            partNumber,
            size,
            uploadId,
          }),
        signature,
      },
      nowSeconds
    );
    if (!check.ok) {
      return authFailure(check);
    }
    if (!(uploadId && isValidPartNumber(partNumber)) || sizeMalformed) {
      return authFailure(REFUSED);
    }
    return { key, ok: true, partNumber, size, uploadId };
  });

export const verifyMultipartPartUrl = (
  ...args: Parameters<typeof multipartPartUrlCheck>
) => Effect.runPromise(multipartPartUrlCheck(...args));
