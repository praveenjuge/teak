import { createHash, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { type Context, Hono } from "hono";
import { fromPromise } from "../boundary/entry";
import { answerJson, handle, handleMiddleware } from "../boundary/route";
import { errorMessage } from "../errors";
import { GlobalDatabase, type VaultStub, Vaults } from "../services";
import { readSecret, settings } from "../services/config";
import { devSeedRoutes } from "./devSeed/routes";
import type { Env } from "./env";
import * as globalSchema from "./global/schema";
import { listBackups } from "./vault/backup";

// Operator routes: not part of the API, not in its OpenAPI document. They
// answer 404 unless TEAK_API_ADMIN_TOKEN is set, and then only to that
// token, so a deploy can't open them by accident.

interface InternalEnv {
  Bindings: Env;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

const requireAdmin = handleMiddleware<InternalEnv>((c, next) =>
  Effect.gen(function* () {
    const expected = readSecret(c.env, settings.teakApiAdminToken);
    if (!expected) {
      return yield* answerJson(
        { code: "NOT_FOUND", error: "No such route" },
        404
      );
    }
    const header = c.req.header("Authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!(token && timingSafeEqual(digest(token), digest(expected)))) {
      return yield* answerJson(
        { code: "UNAUTHENTICATED", error: "Admin token needed" },
        401
      );
    }
    yield* next;
  })
);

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
  GlobalDatabase.use((global) =>
    global.query((db) =>
      db
        .select({
          deletedAt: globalSchema.users.deletedAt,
          deletionStartedAt: globalSchema.users.deletionStartedAt,
        })
        .from(globalSchema.users)
        .where(eq(globalSchema.users.teakUserId, teakUserId))
        .limit(1)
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
const userIdOf = (c: Context<InternalEnv>) => {
  const userId = c.req.param("userId") ?? "";
  return TEAK_USER_ID.test(userId)
    ? Effect.succeed(userId)
    : invalid("Not a Teak user ID");
};

/** The backup bucket, or a 503. */
const backupBucket = (env: Env) =>
  env.VAULT_BACKUPS
    ? Effect.succeed(env.VAULT_BACKUPS)
    : answerJson({ code: "UNAVAILABLE", error: "No backup bucket" }, 503);

/** The request's JSON body, or null when it has none or isn't JSON. */
const jsonBody = (c: Context<InternalEnv>) =>
  fromPromise(() => c.req.json<Record<string, unknown>>().catch(() => null));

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

export const internalRoutes = () => {
  const routes = new Hono<InternalEnv>();
  routes.use("*", requireAdmin);

  /** The account's vault backups in `VAULT_BACKUPS`, oldest first. */
  routes.get(
    "/accounts/:userId/backups",
    handle<InternalEnv>((c) =>
      Effect.gen(function* () {
        const userId = yield* userIdOf(c);
        const bucket = yield* backupBucket(c.env);
        const backups = yield* fromPromise(() => listBackups(bucket, userId));
        return c.json({ backups }, 200);
      })
    )
  );

  /** Backs up the account's vault now, as the nightly sweep does. */
  routes.post(
    "/accounts/:userId/backups",
    handle<InternalEnv>((c) =>
      Effect.gen(function* () {
        const userId = yield* userIdOf(c);
        yield* backupBucket(c.env);
        const backup = yield* Vaults.use((vaults) =>
          vaults.call(userId, (vault) => vault.backUp(userId, { always: true }))
        );
        return backup
          ? c.json(backup, 201)
          : yield* refused("The account is being deleted");
      })
    )
  );

  /**
   * Puts the account's vault back as one of its backups has it. Answers
   * what went back and `undo`, the recovery bookmark from just before. A
   * backup it won't use is 409; one it can't fetch, a server error.
   */
  routes.post(
    "/accounts/:userId/backups/restore",
    handle<InternalEnv>((c) =>
      Effect.gen(function* () {
        const userId = c.req.param("userId") ?? "";
        const body = yield* jsonBody(c);
        const key = body?.key;
        if (!(TEAK_USER_ID.test(userId) && typeof key === "string")) {
          return yield* invalid("Name the backup's key");
        }
        yield* backupBucket(c.env);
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
        return c.json(restored, 200);
      })
    )
  );

  /** A recovery bookmark for the vault: now, or at `?at=` (ms or ISO). */
  routes.get(
    "/accounts/:userId/bookmark",
    handle<InternalEnv>((c) =>
      Effect.gen(function* () {
        const userId = c.req.param("userId") ?? "";
        const at = recoveryTime(c.req.query("at"));
        if (!TEAK_USER_ID.test(userId) || at === null) {
          return yield* invalid("Not a user and time");
        }
        if (outsideRecoveryWindow(at)) {
          return yield* invalid("Pick a time in the last 30 days");
        }
        const bookmark = yield* vaultInvalid(userId, (vault) =>
          vault.bookmark(at)
        );
        return c.json({ bookmark }, 200);
      })
    )
  );

  /**
   * Point-in-time recovery: restores the account's vault to `bookmark`, or
   * to `at` (ms or ISO, the last 30 days), restarts it, and sets search by
   * meaning to catch up. Answers the bookmark it went to and `undo`, which
   * puts it back.
   */
  routes.post(
    "/accounts/:userId/restore",
    handle<InternalEnv>((c) =>
      Effect.gen(function* () {
        const userId = c.req.param("userId") ?? "";
        const body = yield* jsonBody(c);
        const at = recoveryTime(body?.at);
        const named = typeof body?.bookmark === "string" ? body.bookmark : null;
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
        return c.json({ bookmark, embeddings, undo }, 200);
      })
    )
  );

  routes.route("/dev", devSeedRoutes());
  return routes;
};
