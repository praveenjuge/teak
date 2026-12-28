import type { PublicApiOperationId } from "@teak/api/contract";
import { Clock, Effect } from "effect";
import type { ReadResponse } from "./appApi";
import type {
  GlobalDb,
  ReadContext,
  ReadEnv,
  SessionCaller,
  VaultDb,
} from "./context";
import { seenV1Answer } from "./v1/answerWatch";
import { respond, v1Json, v1ReadAnswer } from "./v1/envelope";
import { V1_READS } from "./v1/reads";

// One read, inside the caller's vault (the UserVault Durable Object): the
// read for a `/v1` operation runs with the vault's
// SQLite in place and D1 for the global tables.

export interface ReadCall {
  /** The request limit's bucket to spend first (../writes/requestLimit.ts). */
  chargeTo?: string;
  kind: "v1";
  operationId: PublicApiOperationId;
  params: Record<string, string>;
  /** A Teak app's signed-in caller; null for a key or Connect token. */
  session: SessionCaller | null;
  teakUserId: string;
  url: string;
}

export interface ReadStores {
  global: GlobalDb;
  vault: VaultDb;
}

/** What the backend answers for an operation it doesn't serve. */
export const notServedBody = (what: string) => ({
  code: "NOT_SERVED",
  error: `the backend doesn't serve ${what} yet`,
});

export const readAnswer = Effect.fn("readAnswer")(function* (
  stores: ReadStores,
  env: ReadEnv,
  call: ReadCall
) {
  const read = V1_READS[call.operationId];
  if (!read) {
    return respond(v1Json(501, notServedBody(call.operationId)));
  }
  const ctx: ReadContext = {
    ...stores,
    env,
    now: yield* Clock.currentTimeMillis,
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

export const serveRead = (
  stores: ReadStores,
  env: ReadEnv,
  call: ReadCall
): Promise<ReadResponse> => Effect.runPromise(readAnswer(stores, env, call));
