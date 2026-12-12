import type { AppApiFunctionName } from "@teak/api/appApi/contract";
import type { PublicApiOperationId } from "@teak/api/contract";
import { v1ReadsBody } from "@teak/api/httpApi";
import { Clock, Effect, Result } from "effect";
import { applicationDisconnect } from "../account/workos";
import type { ApiCardSource } from "../auth/v1Caller";
import type { ReadResponse } from "../reads/appApi";
import type { ReadEnv, SessionCaller } from "../reads/context";
import { seenV1Answer } from "../reads/v1/answerWatch";
import { gatewayHeaders, respond } from "../reads/v1/envelope";
import { accountContext, appWriteAnswer } from "./app";
import type { WriteStores } from "./run";
import { v1WriteAnswer } from "./v1/serve";

// One write, inside the caller's vault (the UserVault Durable Object): an app
// mutation or a `/v1` write, run in the vault's own transaction
// (src/backend/writes/run.ts).

export type WriteCall =
  | {
      body: string;
      kind: "app";
      name: AppApiFunctionName;
      requestUrl: string;
      /** The verified session; null for a signed-out call. */
      session: SessionCaller | null;
      /** The session's owner; null for a signed-out call. */
      teakUserId: string | null;
    }
  | {
      body: string;
      cardSource: ApiCardSource;
      idempotencyKey: string | null;
      kind: "v1";
      operationId: PublicApiOperationId;
      params: Record<string, string>;
      /** A Teak app's signed-in caller; null for a key or Connect token. */
      session: SessionCaller | null;
      teakUserId: string;
      url: string;
    }
  | {
      /** A Connect grant's disconnect (src/auth/oauthDisconnect.ts). */
      kind: "oauthDisconnect";
      principal: { clientId: string; consentId: string; workosUserId: string };
      requestUrl: string;
      teakUserId: string;
    };

/**
 * The answer to one write in the caller's vault. A refused write is already
 * its answer; anything a write throws stays a defect.
 */
export const writeAnswer = Effect.fn("writeAnswer")(function* (
  stores: WriteStores,
  env: ReadEnv,
  call: WriteCall
): Effect.fn.Return<ReadResponse> {
  const now = yield* Clock.currentTimeMillis;
  if (call.kind === "oauthDisconnect") {
    const ctx = accountContext(stores, {
      env,
      global: stores.global,
      now,
      requestUrl: call.requestUrl,
      session: null,
      teakUserId: call.teakUserId,
    });
    // D1's own error stays a defect, as it was thrown before.
    const status = yield* applicationDisconnect(ctx, call.principal).pipe(
      Effect.catchTag("GlobalDatabaseFailed", (failed) =>
        Effect.die(failed.cause)
      )
    );
    return {
      status,
      body: "",
      headers: [...gatewayHeaders(), ["Cache-Control", "no-store"]],
    };
  }
  if (call.kind === "app") {
    return yield* appWriteAnswer(
      stores,
      {
        env,
        global: stores.global,
        now,
        requestUrl: call.requestUrl,
        session: call.session,
        teakUserId: call.teakUserId,
      },
      call.name,
      call.body
    );
  }
  let body: unknown;
  if (v1ReadsBody(call.operationId)) {
    const bodyResult = Result.try(() => JSON.parse(call.body));
    if (Result.isFailure(bodyResult)) {
      return respond({
        status: 400,
        body: { code: "BAD_REQUEST", error: "Invalid JSON body" },
      });
    }
    body = bodyResult.success;
  }
  const prepare = {
    env,
    global: stores.global,
    now,
    teakUserId: call.teakUserId,
  };
  const answer = yield* v1WriteAnswer(call.operationId, {
    body,
    cardSource: call.cardSource,
    idempotencyKey: call.idempotencyKey,
    params: call.params,
    prepare,
    query: new URL(call.url).searchParams,
    read: {
      ...prepare,
      requestUrl: call.url,
      session: call.session,
      vault: stores.vault,
    },
    stores,
    url: call.url,
  });
  return seenV1Answer(call.operationId, answer);
});

/** `writeAnswer` as a Promise. */
export const serveWrite = (
  stores: WriteStores,
  env: ReadEnv,
  call: WriteCall
): Promise<ReadResponse> => Effect.runPromise(writeAnswer(stores, env, call));
