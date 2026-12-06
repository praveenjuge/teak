import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { appAnswer, type ReadResponse, runAppRead } from "./appApi";
import type {
  GlobalDb,
  ReadContext,
  ReadEnv,
  SessionCaller,
  VaultDb,
} from "./context";
import { APP_READS } from "./registry";
import { sessionTeakUserId } from "./session";
import { respond, runV1Read, v1Json } from "./v1/envelope";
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

export const serveRead = async (
  stores: ReadStores,
  env: ReadEnv,
  call: ReadCall
): Promise<ReadResponse> => {
  const base = { ...stores, env, now: Date.now() };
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
    return await runAppRead(read, ctx, call.body);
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
  return await runV1Read(read, ctx, {
    params: call.params,
    query: new URL(call.url).searchParams,
    url: call.url,
  });
};
