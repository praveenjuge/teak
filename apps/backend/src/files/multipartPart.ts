import { Effect, Result } from "effect";
import { ObjectWriteBlockedError } from "../deletionGate/deletionGate";
import { errorMessage } from "../errors";
import type { CoreEnv } from "../index";
import { wakeRendererFor } from "../media/rendererClient";
import { multipartPartLimit, multipartPartUrlCheck } from "../protocol";
import { readSecret, settings } from "../services/config";
import {
  allowAnyOriginForSignedUrl,
  requestIdOf,
  signedUrlError,
} from "./responses";

/** One part of a multipart upload, PUT to its signed link. */
export const handleMultipartPart = Effect.fnUntraced(function* (
  request: Request,
  env: CoreEnv,
  url: URL,
  ctx: Pick<ExecutionContext, "waitUntil">
) {
  const requestId = requestIdOf(request);
  const part = yield* multipartPartUrlCheck(
    readSecret(env, settings.filesSigningSecret) ?? "",
    url
  );
  if (!part.ok) {
    return signedUrlError(requestId, part.code, part.message, part.status);
  }
  const { key, partNumber, size: boundSize, uploadId } = part;
  const contentLength = Number.parseInt(
    request.headers.get("content-length") ?? "",
    10
  );
  if (!(request.body && Number.isSafeInteger(contentLength))) {
    return signedUrlError(
      requestId,
      "INVALID_INPUT",
      "Multipart part Content-Length is required",
      411
    );
  }
  if (
    contentLength <= 0 ||
    contentLength > multipartPartLimit(boundSize) ||
    (boundSize !== null && contentLength !== boundSize)
  ) {
    return signedUrlError(
      requestId,
      "PAYLOAD_TOO_LARGE",
      "Multipart part size is invalid",
      413
    );
  }
  if (partNumber === 1) {
    wakeRendererFor(request.headers.get("content-type"), env, ctx);
  }
  const body = request.body;
  // Pass the original fixed-length request stream to R2. Wrapping it in a
  // TransformStream discards the runtime's known-length metadata and makes
  // R2 reject otherwise-valid multipart parts in production.
  const result = yield* Effect.result(
    Effect.tryPromise(() =>
      env.BUCKET.resumeMultipartUpload(key, uploadId).uploadPart(
        partNumber,
        body
      )
    )
  );
  if (Result.isFailure(result)) {
    const error = result.failure.cause;
    if (error instanceof ObjectWriteBlockedError) {
      return signedUrlError(
        requestId,
        "CONFLICT",
        "Object writes are blocked",
        409
      );
    }
    yield* Effect.logError("[backend] multipart part upload failed", {
      error: errorMessage(error),
      partNumber,
    });
    return signedUrlError(
      requestId,
      "INTERNAL",
      "Multipart upload failed",
      500,
      true
    );
  }
  const uploaded = result.success;
  const headers = new Headers({ ETag: uploaded.etag });
  allowAnyOriginForSignedUrl(headers);
  return new Response(null, { status: 204, headers });
});
