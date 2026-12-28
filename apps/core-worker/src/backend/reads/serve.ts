import type { PublicApiOperationId } from "@teak/api/contract";
import { decodeV1Request, type V1Refusal } from "@teak/api/requestCheck";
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
import {
  type AnyV1Call,
  type AnyV1Read,
  respond,
  v1Json,
  v1ReadAnswer,
} from "./v1/envelope";
import { V1_READS } from "./v1/reads";

// One read, inside the caller's vault (the UserVault Durable Object): the
// read for a `/v1` operation runs with the vault's
// SQLite in place and D1 for the global tables.

export interface ReadCall {
  /** The request limit's bucket to spend first (../writes/requestLimit.ts). */
  chargeTo?: string;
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

/** A `/v1` request's checked input, which crosses into the vault as plain values. */
export type DecodedInput = Omit<AnyV1Call, "url">;

/**
 * The checked input, decoded here only for a call from a Worker of the
 * release before, which sent the request as it came.
 */
export const decodedInput = (call: {
  body?: string;
  input?: DecodedInput;
  operationId: PublicApiOperationId;
  params: Readonly<Record<string, string>>;
  url: string;
}): { input: DecodedInput } | { refusal: V1Refusal } =>
  call.input
    ? { input: call.input }
    : decodeV1Request(call.operationId, {
        body: call.body ?? "",
        params: call.params,
        query: new URL(call.url).searchParams,
      });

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
  const read = V1_READS[call.operationId] as AnyV1Read | undefined;
  if (!read) {
    return respond(v1Json(501, notServedBody(call.operationId)));
  }
  const input = decodedInput(call);
  if ("refusal" in input) {
    return respond({ status: 400, body: input.refusal });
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
    yield* v1ReadAnswer(read, ctx, { ...input.input, url: call.url })
  );
});

export const serveRead = (
  stores: ReadStores,
  env: ReadEnv,
  call: ReadCall
): Promise<ReadResponse> => Effect.runPromise(readAnswer(stores, env, call));
