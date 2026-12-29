import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Effect, Fiber, Result } from "effect";
import type { AppUrlEnv } from "../backend/reads/appUrl";
import { madeCardFields } from "../backend/uploads/owner";
import { ObjectWriteBlockedError } from "../deletionGate/deletionGate";
import { errorMessage } from "../errors";
import { type RendererEnv, wakeRendererFor } from "../media/rendererClient";
import {
  type FilesErrorCode,
  filesErrorEnvelope,
  filesSuccessEnvelope,
  SIGNED_REQUEST_HEADERS,
  uploadUrlCheck,
} from "../protocol";
import { readSecret, settings } from "../services/config";
import { uuidUnsafe } from "../services/crypto";
import { log } from "../services/logging";
import { Vaults } from "../services/vaults";

export interface UploadEnv extends RendererEnv {
  BUCKET: R2Bucket;
  FILES_SIGNING_SECRET: string;
}

/**
 * How long an upload's answer waits for its card. The vault carries on past
 * it, and R2's event picks up a card that was never made.
 */
const CARD_WAIT_MS = 25_000;

/**
 * The card of a file that just landed, made in its owner's vault, for the
 * upload's own answer. None when it isn't made: the app then asks for the
 * card (POST /v1/cards), which says why.
 */
const cardOfUpload = (owner: string, key: string) =>
  Vaults.use((vaults) =>
    vaults.call(owner, (vault) => vault.finishUpload(owner, key))
  ).pipe(
    Effect.timeout(CARD_WAIT_MS),
    Effect.map((finished) => finished.cardId),
    Effect.catch((error) =>
      Effect.logWarning("[backend] upload answered without a card").pipe(
        Effect.annotateLogs({ error: errorMessage(error) }),
        Effect.as(undefined)
      )
    )
  );

const signedUploadResponse = (body: unknown, status = 200): Response => {
  const response = Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Access-Control-Expose-Headers", "Content-Length, ETag");
  return response;
};

export const uploadError = (
  requestId: string,
  code: FilesErrorCode,
  message: string,
  status: number
): Response =>
  signedUploadResponse(
    filesErrorEnvelope({ code, message, requestId }),
    status
  );

/**
 * Runs `effect` to its end even if the client hangs up. Cloudflare stops a
 * request's work once its client is gone, unless `waitUntil` holds it: up to
 * 30 seconds more.
 */
const outlivingClient = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  ctx: Pick<ExecutionContext, "waitUntil">
) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const fiber = yield* Effect.forkDetach(effect);
    ctx.waitUntil(Effect.runPromiseWith(context)(Fiber.await(fiber)));
    return yield* Fiber.join(fiber);
  });

/**
 * PUT to a signed upload URL. Once its bytes are in, the file is stored and
 * its card made even if the app is closed before the answer.
 */
export const handleSignedUpload = (
  request: Request,
  env: UploadEnv & AppUrlEnv,
  url: URL,
  ctx: Pick<ExecutionContext, "waitUntil">
) => outlivingClient(takeSignedUpload(request, env, url, ctx), ctx);

const takeSignedUpload = Effect.fnUntraced(function* (
  request: Request,
  env: UploadEnv & AppUrlEnv,
  url: URL,
  ctx: Pick<ExecutionContext, "waitUntil">
) {
  const requestId =
    request.headers.get(SIGNED_REQUEST_HEADERS.requestId) ?? uuidUnsafe();
  const upload = yield* uploadUrlCheck(
    readSecret(env, settings.filesSigningSecret) ?? "",
    url,
    request.headers.get("content-type")
  );
  if (!upload.ok) {
    return uploadError(requestId, upload.code, upload.message, upload.status);
  }
  const { cardFor, contentType, key, size: boundSize } = upload;

  const contentLength = Number.parseInt(
    request.headers.get("content-length") ?? "",
    10
  );
  if (!(request.body && Number.isSafeInteger(contentLength))) {
    return uploadError(
      requestId,
      "INVALID_INPUT",
      "Content-Length is required",
      411
    );
  }
  if (contentLength <= 0 || contentLength > FILES_UPLOAD_MAX_BYTES) {
    return uploadError(
      requestId,
      "PAYLOAD_TOO_LARGE",
      "Uploaded file size is invalid",
      413
    );
  }
  if (boundSize !== null && boundSize !== contentLength) {
    return uploadError(
      requestId,
      "CONFLICT",
      "Uploaded file size does not match the signed size",
      409
    );
  }

  wakeRendererFor(contentType, env, ctx);
  const body = request.body;
  // Pass the original fixed-length stream straight to R2; wrapping it would
  // drop the runtime's known-length metadata and break direct uploads.
  const result = yield* Effect.result(
    Effect.tryPromise(() =>
      env.BUCKET.put(key, body, {
        httpMetadata: { contentType },
      })
    )
  );
  if (Result.isFailure(result)) {
    const error = result.failure.cause;
    if (error instanceof ObjectWriteBlockedError) {
      // A file sent again after its card was made, whose answer was lost.
      const cardId = cardFor ? yield* cardOfUpload(cardFor, key) : undefined;
      if (cardId) {
        return signedUploadResponse(
          filesSuccessEnvelope(requestId, {
            key,
            size: contentLength,
            ...madeCardFields(env, url.href, cardId),
          })
        );
      }
      return uploadError(
        requestId,
        "CONFLICT",
        "Object writes are blocked",
        409
      );
    }
    log.error("[backend] upload failed", {
      error: errorMessage(error),
      key,
    });
    return uploadError(requestId, "INTERNAL", "Upload failed", 500);
  }
  const stored = result.success;
  const cardId = cardFor ? yield* cardOfUpload(cardFor, key) : undefined;
  const response = signedUploadResponse(
    filesSuccessEnvelope(requestId, {
      etag: stored.httpEtag,
      key,
      size: contentLength,
      ...madeCardFields(env, url.href, cardId),
    })
  );
  response.headers.set("ETag", stored.httpEtag);
  return response;
});
