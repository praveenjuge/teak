import type { PublicApiOperationId } from "@teak/api/contract";
import { Clock, Effect } from "effect";
import { applicationDisconnect } from "../account/workos";
import type { ApiCardSource } from "../auth/v1Caller";
import type { ReadResponse } from "../reads/appApi";
import type { ReadEnv, SessionCaller } from "../reads/context";
import { type DecodedInput, decodedInput } from "../reads/serve";
import { seenV1Answer } from "../reads/v1/answerWatch";
import { gatewayHeaders, respond } from "../reads/v1/envelope";
import { accountContext } from "./accountContext";
import type { WriteStores } from "./run";
import { v1WriteAnswer } from "./v1/serve";

// One write, inside the caller's vault (the UserVault Durable Object): a
// `/v1` write, run in the vault's own transaction
// (src/backend/writes/run.ts).

export type WriteCall =
  | {
      /** As sent, for a vault of the release before. */
      body?: string;
      cardSource: ApiCardSource;
      /** The request limit's bucket to spend first (./requestLimit.ts). */
      chargeTo?: string;
      idempotencyKey: string | null;
      /** The request, as the contract decoded it. */
      input?: DecodedInput;
      kind: "v1";
      operationId: PublicApiOperationId;
      params: Record<string, string>;
      /** A Teak app's signed-in caller; null for a key or Connect token. */
      session: SessionCaller | null;
      teakUserId: string;
      url: string;
    }
  | {
      kind: "oauthDisconnect";
      principal: { clientId: string; consentId: string; workosUserId: string };
      requestUrl: string;
      teakUserId: string;
    };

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
  const input = decodedInput(call);
  if ("refusal" in input) {
    return respond({ status: 400, body: input.refusal });
  }
  const prepare = {
    env,
    global: stores.global,
    now,
    teakUserId: call.teakUserId,
  };
  const answer = yield* v1WriteAnswer(call.operationId, {
    ...input.input,
    cardSource: call.cardSource,
    idempotencyKey: call.idempotencyKey,
    prepare,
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

export const serveWrite = (
  stores: WriteStores,
  env: ReadEnv,
  call: WriteCall
): Promise<ReadResponse> => Effect.runPromise(writeAnswer(stores, env, call));
