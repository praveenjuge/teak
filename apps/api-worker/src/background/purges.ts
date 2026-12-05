import { POSTHOG_UI_HOST, posthogProjectId } from "@teak/convex/shared/posthog";
import { VECTOR_DELETE_MAX_IDS } from "@teak/files-protocol";
import type { BackgroundEnv } from "./context";
import { callCoreOp } from "./core";
import { type DispatchRow, registerDispatchKind } from "./dispatch";

// The outbox kinds only teak-api records, which the vault sends itself when
// they come due (`call` delivery), retried with the outbox's backoff:
// - `purgeEdgeIdentity`: revoked credentials' entries in the edge's identity
//   cache (`purge-edge-identity`), so the edge stops treating them as their
//   owner's at once (Convex's `edgeIdentity.ts` schedules the same op).
// - `purgeUserVectors`: a deleted account's vectors, by ID and shard
//   (`vector-delete`), as the Core Worker's account deletion does for Convex.
// - `deleteAnalyticsPerson`: a deleted account's PostHog person, events and
//   recordings (`accountDeletion/analytics.ts`).

/** Values only these sends read. */
export interface PurgeEnv extends BackgroundEnv {
  POSTHOG_PERSON_DELETION_API_KEY?: string;
  POSTHOG_PROJECT_ID?: string;
}

const POSTHOG_DELETION_TIMEOUT_MS = 30_000;

// bulk_delete reports a failed step per person it could not delete. These two
// steps fail only after the person is gone, so a retry would find nothing.
const STEPS_AFTER_PERSON_DELETED = new Set([
  "log_activity",
  "publish_clickhouse_tombstone",
]);

const purgeEdgeIdentity = async (env: BackgroundEnv, row: DispatchRow) => {
  const keys = row.keys ?? [];
  if (keys.length === 0) {
    return;
  }
  const outcome = await callCoreOp(env, {
    op: "purge-edge-identity",
    params: { keys },
  });
  if (outcome.kind !== "ok") {
    throw new Error(`purge_edge_identity_${outcome.code}`);
  }
};

const purgeUserVectors = async (env: BackgroundEnv, row: DispatchRow) => {
  const { ids, shard } = (row.params ?? {}) as {
    ids?: string[];
    shard?: number;
  };
  if (!(Array.isArray(ids) && typeof shard === "number")) {
    return;
  }
  for (let start = 0; start < ids.length; start += VECTOR_DELETE_MAX_IDS) {
    const outcome = await callCoreOp(env, {
      op: "vector-delete",
      params: { ids: ids.slice(start, start + VECTOR_DELETE_MAX_IDS), shard },
    });
    if (outcome.kind !== "ok") {
      throw new Error(`vector_delete_${outcome.code}`);
    }
  }
};

/** `deletePostHogPerson`: skipped where analytics aren't captured. */
export const deleteAnalyticsPerson = async (
  env: PurgeEnv,
  row: DispatchRow,
  fetcher: typeof fetch = fetch
) => {
  const { distinctId } = (row.params ?? {}) as { distinctId?: string };
  if (!(distinctId && env.POSTHOG_PROJECT_TOKEN?.trim())) {
    return;
  }
  const apiKey = env.POSTHOG_PERSON_DELETION_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("deletion_posthog_failed:unconfigured");
  }
  const response = await fetcher(
    `${POSTHOG_UI_HOST}/api/projects/${posthogProjectId(env.POSTHOG_PROJECT_ID)}/persons/bulk_delete/`,
    {
      body: JSON.stringify({
        delete_events: true,
        delete_recordings: true,
        distinct_ids: [distinctId],
      }),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(POSTHOG_DELETION_TIMEOUT_MS),
    }
  );
  if (!response.ok) {
    throw new Error(`deletion_posthog_failed:status_${response.status}`);
  }
  const body = (await response.json().catch(() => null)) as {
    deletion_errors?: { step?: unknown }[];
  } | null;
  if (!body) {
    throw new Error("deletion_posthog_failed:invalid_response");
  }
  if (
    body.deletion_errors?.some(
      (error) =>
        !(
          typeof error.step === "string" &&
          STEPS_AFTER_PERSON_DELETED.has(error.step)
        )
    )
  ) {
    throw new Error("deletion_posthog_failed:incomplete");
  }
};

registerDispatchKind("purgeEdgeIdentity", {
  delivery: "call",
  run: (bg, row) => purgeEdgeIdentity(bg.env, row),
});

registerDispatchKind("purgeUserVectors", {
  delivery: "call",
  run: (bg, row) => purgeUserVectors(bg.env, row),
});

registerDispatchKind("deleteAnalyticsPerson", {
  delivery: "call",
  run: (bg, row) => deleteAnalyticsPerson(bg.env as PurgeEnv, row),
});
