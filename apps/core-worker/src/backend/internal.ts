import { createHash, timingSafeEqual } from "node:crypto";
import { Effect } from "effect";
import { fromPromise } from "../boundary/entry";
import { answerJson } from "../boundary/route";
import {
  guarded,
  jsonBody,
  pathParam,
  prefixed,
  queryParam,
  route,
  type WorkerRequest,
} from "../boundary/router";
import { errorMessage } from "../errors";
import { GlobalDatabase, type VaultStub, Vaults } from "../services";
import { readSecret, settings } from "../services/config";
import { asGlobalFailure } from "../services/globalDatabase";
import { devSeedRoutes } from "./devSeed/routes";
import type { Env } from "./env";
import { listBackups } from "./vault/backup";

// Operator routes: not part of the API, not in its OpenAPI document. They
// answer 404 unless TEAK_API_ADMIN_TOKEN is set, and then only to that
// token, so a deploy can't open them by accident.

const digest = (value: string) => createHash("sha256").update(value).digest();

const requireAdmin = ({ env, request }: WorkerRequest["Service"]) =>
  Effect.gen(function* () {
    const expected = readSecret(env, settings.teakApiAdminToken);
    if (!expected) {
      return yield* answerJson(
        { code: "NOT_FOUND", error: "No such route" },
        404
      );
    }
    const header = request.headers.get("Authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!(token && timingSafeEqual(digest(token), digest(expected)))) {
      return yield* answerJson(
        { code: "UNAUTHENTICATED", error: "Admin token needed" },
        401
      );
    }
  });

/**
 * Teak user IDs are `teak_<id>` (older ones other plain IDs). A name with a
 * leading `__` is a probe vault (`__healthz__`), never a user's.
 */
const TEAK_USER_ID = /^(?!__)[A-Za-z0-9_-]{1,128}$/;

/**
 * A time to recover to, as ms or an ISO date: undefined when none is given,
 * null when it isn't a time.
 */
const recoveryTime = (value: unknown): number | undefined | null => {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  let at = Number.NaN;
  if (typeof value === "number") {
    at = value;
  } else if (typeof value === "string") {
    at = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  }
  return Number.isFinite(at) ? at : null;
};

/** Point-in-time recovery reaches back 30 days. */
const RECOVERY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const outsideRecoveryWindow = (at: number | undefined) =>
  at !== undefined && (at > Date.now() || at < Date.now() - RECOVERY_WINDOW_MS);

/** Why the account's vault can't be restored: gone, or being deleted. */
const accountRefusal = (teakUserId: string) =>
  GlobalDatabase.use(({ sql }) =>
    asGlobalFailure(
      sql<{
        deletedAt: number | null;
        deletionStartedAt: number | null;
      }>`SELECT deleted_at AS "deletedAt", deletion_started_at AS "deletionStartedAt" FROM users WHERE teak_user_id = ${teakUserId} LIMIT 1`
    )
  ).pipe(
    Effect.map(([owner]) => {
      if (!owner) {
        return "No such account";
      }
      return owner.deletedAt !== null || owner.deletionStartedAt !== null
        ? "The account is deleted or being deleted: restoring would bring its data back"
        : null;
    })
  );

const invalid = (error: string) => answerJson({ code: "INVALID", error }, 400);
const refused = (error: string) => answerJson({ code: "REFUSED", error }, 409);

/** The route's user ID, or a 400. */
const userIdOf = Effect.flatMap(pathParam("userId"), (userId) =>
  TEAK_USER_ID.test(userId)
    ? Effect.succeed(userId)
    : invalid("Not a Teak user ID")
);

/** The backup bucket, or a 503. */
const backupBucket = (env: Env) =>
  env.VAULT_BACKUPS
    ? Effect.succeed(env.VAULT_BACKUPS)
    : answerJson({ code: "UNAVAILABLE", error: "No backup bucket" }, 503);

/** A vault call whose refusal (a thrown Error) answers 400 with its message. */
const vaultInvalid = <T>(
  userId: string,
  run: (vault: VaultStub) => PromiseLike<T> | T
) =>
  Vaults.use((vaults) => vaults.call(userId, run)).pipe(
    Effect.catchTag("VaultCallFailed", ({ cause }) =>
      invalid(errorMessage(cause))
    )
  );

/** The operator routes, under `/internal`, all behind the admin token. */
export const internalRoutes = () =>
  prefixed(
    "/internal",
    guarded(requireAdmin, [
      /** The account's vault backups in `VAULT_BACKUPS`, oldest first. */
      route("GET", "/accounts/:userId/backups", ({ env }) =>
        Effect.gen(function* () {
          const userId = yield* userIdOf;
          const bucket = yield* backupBucket(env);
          const backups = yield* fromPromise(() => listBackups(bucket, userId));
          return Response.json({ backups }, { status: 200 });
        })
      ),

      /** Backs up the account's vault now, as the nightly sweep does. */
      route("POST", "/accounts/:userId/backups", ({ env }) =>
        Effect.gen(function* () {
          const userId = yield* userIdOf;
          yield* backupBucket(env);
          const backup = yield* Vaults.use((vaults) =>
            vaults.call(userId, (vault) =>
              vault.backUp(userId, { always: true })
            )
          );
          return backup
            ? Response.json(backup, { status: 201 })
            : yield* refused("The account is being deleted");
        })
      ),

      /**
       * Puts the account's vault back as one of its backups has it. Answers
       * what went back and `undo`, the recovery bookmark from just before. A
       * backup it won't use is 409; one it can't fetch, a server error.
       */
      route("POST", "/accounts/:userId/backups/restore", ({ env, request }) =>
        Effect.gen(function* () {
          const userId = yield* pathParam("userId");
          const body = yield* jsonBody(request);
          const key = body?.key;
          if (!(TEAK_USER_ID.test(userId) && typeof key === "string")) {
            return yield* invalid("Name the backup's key");
          }
          yield* backupBucket(env);
          const refusal = yield* accountRefusal(userId);
          if (refusal) {
            return yield* refused(refusal);
          }
          const restored = yield* Vaults.use((vaults) =>
            vaults.call(
              userId, // async: the RPC answer is a union TS can't infer otherwise.
              async (vault) => await vault.restoreFromBackup(userId, key)
            )
          );
          if ("refused" in restored) {
            return yield* refused(restored.refused);
          }
          yield* Effect.log("[restore] vault restored from a backup");
          return Response.json(restored, { status: 200 });
        })
      ),

      /** A recovery bookmark for the vault: now, or at `?at=` (ms or ISO). */
      route("GET", "/accounts/:userId/bookmark", ({ request }) =>
        Effect.gen(function* () {
          const userId = yield* pathParam("userId");
          const at = recoveryTime(queryParam(request, "at"));
          if (!TEAK_USER_ID.test(userId) || at === null) {
            return yield* invalid("Not a user and time");
          }
          if (outsideRecoveryWindow(at)) {
            return yield* invalid("Pick a time in the last 30 days");
          }
          const bookmark = yield* vaultInvalid(userId, (vault) =>
            vault.bookmark(at)
          );
          return Response.json({ bookmark }, { status: 200 });
        })
      ),

      /**
       * Point-in-time recovery: restores the account's vault to `bookmark`, or
       * to `at` (ms or ISO, the last 30 days), restarts it, and sets search by
       * meaning to catch up. Answers the bookmark it went to and `undo`, which
       * puts it back.
       */
      route("POST", "/accounts/:userId/restore", ({ request }) =>
        Effect.gen(function* () {
          const userId = yield* pathParam("userId");
          const body = yield* jsonBody(request);
          const at = recoveryTime(body?.at);
          const named =
            typeof body?.bookmark === "string" ? body.bookmark : null;
          if (
            !TEAK_USER_ID.test(userId) ||
            (named === null && at === undefined)
          ) {
            return yield* invalid("Name a bookmark or a time to restore to");
          }
          if (at === null || outsideRecoveryWindow(at)) {
            return yield* invalid("Pick a time in the last 30 days");
          }
          const vaults = yield* Vaults;
          const refusal =
            (yield* accountRefusal(userId)) ??
            (yield* vaults.call(userId, (stub) => stub.restoreRefusal()));
          if (refusal) {
            return yield* refused(refusal);
          }
          const before = yield* vaults.call(userId, (stub) =>
            stub.vectorLedger()
          );
          const bookmark =
            named ?? (yield* vaultInvalid(userId, (stub) => stub.bookmark(at)));
          const { undo } = yield* vaultInvalid(userId, (stub) =>
            stub.restoreToBookmark(bookmark)
          );
          // The restart ends the vault's current run, so the call itself
          // fails; the next call reaches the vault as restored, or says it
          // wasn't.
          yield* vaults
            .call(userId, (stub) => stub.restart())
            .pipe(Effect.ignore);
          const recovered = yield* vaults.call(
            userId,
            // async: the RPC answer is a union TS can't infer otherwise.
            async (stub) => await stub.reconcileAfterRecovery(before)
          );
          if (!recovered.applied) {
            return yield* answerJson(
              {
                code: "INTERNAL",
                error:
                  "The vault didn't restart into the restore, which waits for its next start: send this again to apply it now",
              },
              500
            );
          }
          const { embeddings } = recovered;
          yield* Effect.log("[restore] vault restored to a bookmark");
          return Response.json({ bookmark, embeddings, undo }, { status: 200 });
        })
      ),

      ...prefixed("/dev", devSeedRoutes()),
    ])
  );
