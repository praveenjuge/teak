import type { AppApiFunctionName } from "@teak/convex/shared/appApiContract";
import type { PublicApiOperationId } from "@teak/convex/shared/publicApiContract";
import type { ReadResponse } from "./appApi";
import { runAppRead } from "./appApi";
import type {
  GlobalDb,
  ReadContext,
  ReadEnv,
  SessionCaller,
  VaultDb,
} from "./context";
import { APP_READS } from "./registry";
import { sessionTeakUserId } from "./session";
import { runV1Read } from "./v1/envelope";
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
      shadow: boolean;
    }
  | {
      kind: "v1";
      operationId: PublicApiOperationId;
      params: Record<string, string>;
      shadow: boolean;
      teakUserId: string;
      url: string;
    };

export interface ReadStores {
  global: GlobalDb;
  vault: VaultDb;
}

const notServed = (what: string): ReadResponse => ({
  status: 501,
  body: JSON.stringify({
    code: "NOT_SERVED",
    error: `teak-api doesn't serve ${what} yet`,
  }),
  headers: [["Content-Type", "application/json; charset=utf-8"]],
});

export const serveRead = async (
  stores: ReadStores,
  env: ReadEnv,
  call: ReadCall
): Promise<ReadResponse> => {
  const base = { ...stores, env, now: Date.now(), shadow: call.shadow };
  if (call.kind === "app") {
    const read = APP_READS[call.name];
    if (!read) {
      return notServed(call.name);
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
    return notServed(call.operationId);
  }
  const ctx: ReadContext = {
    ...base,
    requestUrl: call.url,
    session: null,
    teakUserId: call.teakUserId,
  };
  return await runV1Read(read, ctx, {
    params: call.params,
    query: new URL(call.url).searchParams,
    url: call.url,
  });
};
