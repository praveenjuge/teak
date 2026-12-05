import { internal } from "@teak/convex/_generated/api";
import {
  normalizeConvexSiteUrl,
  signWorkflowRpcRequest,
  type WorkflowRpcResponse,
} from "@teak/files-protocol";
import { getFunctionName } from "convex/server";
import type { Env } from "../env";
import { readAccount } from "../router/accounts";
import { vaultFor } from "../vault/userVault";
import type { ConvexDocument } from "./codec";
import {
  CopyRefusedError,
  type CopyReport,
  type CopySource,
  type CopyTargets,
  copyAccount,
} from "./copyAccount";
import { globalStore } from "./store";
import { type CopySpec, codecFor } from "./tables";

// The copy wired to the real systems: Convex through the workflow RPC
// gateway, signed with this deployment's WORKFLOW_RPC_SECRET as the Core
// Worker signs its calls, and the user's vault and D1 as targets.

const READ_PAGE = getFunctionName(internal.accountCopy.readPage);
const READ_TIMEOUT_MS = 60_000;

/** The Convex deployment the copy reads, when this Worker is set up for it. */
export const copySourceConfig = (env: Env) => {
  const siteUrl = normalizeConvexSiteUrl(env.CONVEX_SITE_URL);
  return siteUrl && env.WORKFLOW_RPC_SECRET
    ? { siteUrl, secret: env.WORKFLOW_RPC_SECRET }
    : null;
};

/**
 * One signed call to the Convex deployment's workflow RPC gateway, as the
 * Core Worker makes them. A 401, 403 or 503 throws `CopyRefusedError`.
 */
export const callConvexRpc = async <T>(
  { secret, siteUrl }: { secret: string; siteUrl: string },
  call: { args: unknown; kind: "mutation" | "query"; name: string },
  fetcher: typeof fetch = fetch
): Promise<T> => {
  const body = JSON.stringify(call);
  const signed = await signWorkflowRpcRequest({
    body,
    convexSiteUrl: siteUrl,
    secret,
  });
  const response = await fetcher(signed.url, {
    body,
    headers: signed.headers,
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  if ([401, 403, 503].includes(response.status)) {
    await response.body?.cancel();
    throw new CopyRefusedError(`Convex refused the call (${response.status})`);
  }
  const envelope = (await response
    .json()
    .catch(() => null)) as WorkflowRpcResponse | null;
  if (!(response.ok && envelope)) {
    throw new Error(`Convex answered ${response.status}`);
  }
  if (!envelope.ok) {
    throw new Error(envelope.error.message);
  }
  return envelope.value as T;
};

export const convexCopySource = (
  source: { secret: string; siteUrl: string },
  fetcher: typeof fetch = fetch
): CopySource => ({
  readPage: (table, userId, cursor, numItems) =>
    callConvexRpc<{ cursor: string | null; docs: ConvexDocument[] }>(
      source,
      {
        kind: "query",
        name: READ_PAGE,
        args: { table, userId, cursor, numItems },
      },
      fetcher
    ),
});

export const copyTargets = (env: Env, userId: string): CopyTargets => {
  const vault = vaultFor(env, userId);
  const scoped = (spec: CopySpec) => {
    if (spec.home !== "global") {
      throw new Error(`not a global table: ${spec.convex}`);
    }
    return { codec: codecFor(spec), userId, where: spec.scope.where };
  };
  return {
    vault: {
      write: (spec, rows) => vault.copyWrite(spec.convex, rows),
      ids: (spec) => vault.copyIds(spec.convex),
      remove: (spec, ids) => vault.copyRemove(spec.convex, ids),
      digest: (spec) => vault.copyDigest(spec.convex),
    },
    global: {
      write: (spec, rows) =>
        globalStore.write(env.GLOBAL_DB, scoped(spec), rows),
      ids: (spec) => globalStore.ids(env.GLOBAL_DB, scoped(spec)),
      remove: (spec, ids) =>
        globalStore.remove(env.GLOBAL_DB, scoped(spec), ids),
      digest: (spec) => globalStore.digest(env.GLOBAL_DB, scoped(spec)),
    },
    checkSearchIndexes: () => vault.checkSearchIndexes(),
  };
};

/**
 * Why a copy from Convex may not run for this account now, or null. Only an
 * account Convex serves is copied, and one being moved only by its own move
 * (`moveId`): once it is on teak-api its vault is the account's own, and a
 * copy would overwrite it. The vault refuses such writes too
 * (`UserVault.copyWrite`).
 */
export const copyRefusal = async (
  db: D1Database,
  userId: string,
  moveId?: string
): Promise<string | null> => {
  const account = await readAccount(db, userId);
  if (!account || account.backend === "convex") {
    return null;
  }
  if (account.backend === "moving" && moveId && account.move_id === moveId) {
    return null;
  }
  return account.backend === "moving"
    ? "This account is moving to teak-api"
    : "This account is on teak-api";
};

/** Copies one user's rows from the configured Convex deployment. */
export const runAccountCopy = async (
  env: Env,
  source: { secret: string; siteUrl: string },
  userId: string,
  options: { moveId?: string } = {}
): Promise<CopyReport> => {
  const refusal = await copyRefusal(env.GLOBAL_DB, userId, options.moveId);
  if (refusal) {
    throw new CopyRefusedError(refusal);
  }
  return await copyAccount({
    source: convexCopySource(source),
    targets: copyTargets(env, userId),
    userId,
  });
};
