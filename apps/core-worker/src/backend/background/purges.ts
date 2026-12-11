import { VECTOR_DELETE_MAX_IDS } from "@teak/shared/files/embeddings";
import { POSTHOG_UI_HOST, posthogProjectId } from "@teak/shared/posthog";
import { Data, Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { discardBody, vendorHttpClient } from "../../http/safeHttpClient";
import { readSecret, readText, settings } from "../../services/config";
import type { BackgroundEnv } from "./context";
import { coreOp } from "./core";
import { type DispatchRow, registerDispatchKind } from "./dispatch";

// The outbox kinds only the backend records, which the vault sends itself when
// they come due (`call` delivery), retried with the outbox's backoff:
// - `purgeUserVectors`: a deleted account's vectors, by ID and shard
//   (`vector-delete`).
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

const purgeUserVectors = Effect.fn("purges.userVectors")(function* (
  env: BackgroundEnv,
  row: DispatchRow
) {
  const { ids, shard } = (row.params ?? {}) as {
    ids?: string[];
    shard?: number;
  };
  if (!(Array.isArray(ids) && typeof shard === "number")) {
    return;
  }
  for (let start = 0; start < ids.length; start += VECTOR_DELETE_MAX_IDS) {
    const outcome = yield* coreOp(
      env,
      (core) =>
        core.vectorDelete({
          ids: ids.slice(start, start + VECTOR_DELETE_MAX_IDS),
          shard,
        }),
      { timeoutMs: 30_000 }
    );
    if (outcome.kind !== "ok") {
      return yield* Effect.fail(new Error(`vector_delete_${outcome.code}`));
    }
  }
});

/** PostHog refused or lost a person deletion; the outbox retries it. */
export class AnalyticsDeletionFailed extends Data.TaggedError(
  "AnalyticsDeletionFailed"
)<{ readonly reason: string }> {
  override get message() {
    return `deletion_posthog_failed:${this.reason}`;
  }
}

/** The part of `bulk_delete`'s answer Teak reads. */
const BulkDeleteAnswer = Schema.Struct({
  deletion_errors: Schema.optional(
    Schema.Array(Schema.Struct({ step: Schema.optional(Schema.Unknown) }))
  ),
});

/** Deletes one PostHog person with their events and recordings. */
const deletePostHogPerson = Effect.fn("PostHog.deletePerson")(function* (
  projectId: string | undefined,
  apiKey: string,
  distinctId: string
) {
  const client = yield* HttpClient.HttpClient;
  const fail = (reason: string) => new AnalyticsDeletionFailed({ reason });
  const response = yield* client
    .execute(
      HttpClientRequest.post(
        `${POSTHOG_UI_HOST}/api/projects/${posthogProjectId(projectId)}/persons/bulk_delete/`
      ).pipe(
        HttpClientRequest.bearerToken(apiKey),
        HttpClientRequest.bodyJsonUnsafe({
          delete_events: true,
          delete_recordings: true,
          distinct_ids: [distinctId],
        })
      )
    )
    .pipe(
      Effect.timeoutOrElse({
        duration: POSTHOG_DELETION_TIMEOUT_MS,
        orElse: () => Effect.fail(fail("timeout")),
      }),
      Effect.mapError((error) =>
        error instanceof AnalyticsDeletionFailed ? error : fail("unreachable")
      )
    );
  if (response.status < 200 || response.status >= 300) {
    yield* discardBody(response);
    return yield* fail(`status_${response.status}`);
  }
  const body = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(BulkDeleteAnswer)),
    Effect.mapError(() => fail("invalid_response"))
  );
  if (
    body.deletion_errors?.some(
      (error) =>
        !(
          typeof error.step === "string" &&
          STEPS_AFTER_PERSON_DELETED.has(error.step)
        )
    )
  ) {
    return yield* fail("incomplete");
  }
});

/** `deletePostHogPerson`: skipped where analytics aren't captured. */
export const analyticsPersonDeletion = Effect.fn("purges.analyticsPerson")(
  function* (env: PurgeEnv, row: DispatchRow, fetcher?: typeof fetch) {
    const { distinctId } = (row.params ?? {}) as { distinctId?: string };
    if (
      !(distinctId && readSecret(env, settings.posthogProjectToken)?.trim())
    ) {
      return;
    }
    const apiKey = readSecret(
      env,
      settings.posthogPersonDeletionApiKey
    )?.trim();
    if (!apiKey) {
      return yield* Effect.fail(
        new AnalyticsDeletionFailed({ reason: "unconfigured" })
      );
    }
    yield* deletePostHogPerson(
      readText(env, settings.posthogProjectId),
      apiKey,
      distinctId
    ).pipe(
      // A redirect is an answer to report, never one to follow with the key.
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "manual",
      }),
      Effect.provide(vendorHttpClient(fetcher))
    );
  }
);

/** `analyticsPersonDeletion` as a Promise. */
export const deleteAnalyticsPerson = (
  ...args: Parameters<typeof analyticsPersonDeletion>
): Promise<void> => Effect.runPromise(analyticsPersonDeletion(...args));

registerDispatchKind("purgeUserVectors", {
  delivery: "call",
  run: (bg, row) => purgeUserVectors(bg.env, row),
});

registerDispatchKind("deleteAnalyticsPerson", {
  delivery: "call",
  run: (bg, row) => analyticsPersonDeletion(bg.env as PurgeEnv, row),
});
