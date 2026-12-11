import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { Clock, Effect } from "effect";
import { appAnswer, appReadAnswer, type ReadResponse } from "./appApi";
import type {
  GlobalDb,
  ReadContext,
  ReadEnv,
  SessionCaller,
  VaultDb,
} from "./context";
import { APP_READS } from "./registry";
import { sessionTeakUserId } from "./session";
import { seenV1Answer } from "./v1/answerWatch";
import { respond, v1Json, v1ReadAnswer } from "./v1/envelope";
import { V1_READS } from "./v1/reads";

// One read, inside the caller's vault (the UserVault Durable Object): the
// ported read for an app function or `/v1` operation runs with the vault's
// SQLite in place and D1 for the global tables.

export type ReadCall =
  | {
      body: string;
      kind: "app";
      name: AppApiFunctionName;
      requestUrl: string;
      session: SessionCaller | null;
    }
  | {
      kind: "v1";
      operationId: PublicApiOperationId;
      params: Record<string, string>;
      /** A Teak app's signed-in caller; null for a key or Connect token. */
      session: SessionCaller | null;
      teakUserId: string;
      url: string;
    };

export interface ReadStores {
  global: GlobalDb;
  vault: VaultDb;
}

/** What the backend answers for an app function or operation it doesn't serve. */
export const notServedBody = (what: string) => ({
  code: "NOT_SERVED",
  error: `the backend doesn't serve ${what} yet`,
});

/**
 * The answer to one read in the caller's vault. A ported read's own
 * failure is already its answer; anything it throws stays a defect.
 */
export const readAnswer = Effect.fn("readAnswer")(function* (
  stores: ReadStores,
  env: ReadEnv,
  call: ReadCall
) {
  const base = { ...stores, env, now: yield* Clock.currentTimeMillis };
  if (call.kind === "app") {
    const read = APP_READS[call.name];
    if (!read) {
      return appAnswer(501, notServedBody(call.name));
    }
    const ctx: ReadContext = {
      ...base,
      requestUrl: call.requestUrl,
      session: call.session,
      teakUserId: sessionTeakUserId(call.session),
    };
    return yield* appReadAnswer(read, ctx, call.body);
  }
  const read = V1_READS[call.operationId];
  if (!read) {
    return respond(v1Json(501, notServedBody(call.operationId)));
  }
  const ctx: ReadContext = {
    ...base,
    requestUrl: call.url,
    session: call.session,
    teakUserId: call.teakUserId,
  };
  return seenV1Answer(
    call.operationId,
    yield* v1ReadAnswer(read, ctx, {
      params: call.params,
      query: new URL(call.url).searchParams,
      url: call.url,
    })
  );
});

/** `readAnswer` as a Promise. */
export const serveRead = (
  stores: ReadStores,
  env: ReadEnv,
  call: ReadCall
): Promise<ReadResponse> => Effect.runPromise(readAnswer(stores, env, call));
