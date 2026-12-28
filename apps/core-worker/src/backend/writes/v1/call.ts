import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Input } from "@teak/api/httpApi";
import type { Effect } from "effect";
import type { AccountContext } from "../../account/context";
import type { ApiCardSource } from "../../auth/v1Caller";
import type { ReadContext } from "../../reads/context";
import type { V1Answer } from "../../reads/v1/envelope";
import { accountContext } from "../accountContext";
import {
  type PrepareContext,
  type VaultWork,
  vaultWrite,
  type WriteStores,
} from "../run";

/** What every `/v1` write is called with, whichever operation it is. */
export interface V1WriteScope {
  readonly cardSource: ApiCardSource;
  readonly idempotencyKey: string | null;
  readonly prepare: PrepareContext;
  readonly read: ReadContext;
  readonly stores: WriteStores;
  readonly url: string;
}

/** One write's request, as the contract decoded it, and its scope. */
export type V1WriteCall<Id extends PublicApiOperationId> = V1WriteScope &
  V1Input<Id>;

export type V1Write<Id extends PublicApiOperationId> = (
  call: V1WriteCall<Id>
) => Effect.Effect<V1Answer, unknown>;

export type V1Writes = {
  readonly [Id in PublicApiOperationId]?: V1Write<Id>;
};

/** A write in the caller's vault, in a transaction of its own. */
export const inVault = <A, E>(call: V1WriteScope, work: VaultWork<A, E>) =>
  vaultWrite(call.stores, call.prepare, work);

/** The account's own context (../../account/context.ts), session included. */
export const accountOf = (call: V1WriteScope): AccountContext =>
  accountContext(call.stores, {
    ...call.prepare,
    requestUrl: call.url,
    session: call.read.session,
  });

export const noContent = (): V1Answer => ({ status: 204, body: null });
