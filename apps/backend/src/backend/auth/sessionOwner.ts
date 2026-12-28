import { Clock, Effect } from "effect";
import type { GlobalDatabaseFailed } from "../../services";
import { globalHandle } from "../../services/globalDatabase";
import type { ResolvedOwner } from "../reads/context";
import { resolveSessionOwner } from "../reads/session";

// Which Teak user a signed-in app session acts as, read on every `/v1` call
// an app makes. Two shortcuts keep that read off the D1 primary (APAC):
//
// - An isolate keeps each verified mapping for OWNER_TTL_MS, so a busy user
//   reads D1 about twice a minute per isolate instead of on every call.
//   Only live, verified owners are kept; a refusal is always read fresh.
// - The read goes to the nearest D1 read replica (Sessions API). A replica
//   can trail the primary by a moment, so any refusal it gives (a user who
//   just signed up, say) is read again from the primary before it stands.
//
// While D1 can't be read at all, a mapping up to OWNER_OUTAGE_TTL_MS old still
// stands, so signed-in people can go on.
//
// A deleted or deleting account can keep acting for up to OWNER_TTL_MS in an
// isolate that cached it; account deletion fences the vault itself.

export const OWNER_TTL_MS = 30_000;
export const OWNER_OUTAGE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHED_OWNERS = 1000;

interface CachedOwner {
  readonly at: number;
  readonly teakUserId: string;
}

const owners = new Map<string, CachedOwner>();

/** Forgets every cached owner (tests). */
export const clearSessionOwners = (): void => owners.clear();

const remember = (workosUserId: string, teakUserId: string, at: number) => {
  owners.delete(workosUserId);
  owners.set(workosUserId, { at, teakUserId });
  if (owners.size > MAX_CACHED_OWNERS) {
    const oldest = owners.keys().next().value;
    if (oldest !== undefined) {
      owners.delete(oldest);
    }
  }
};

// Effect SQL only prepares and batches statements, which a session does as
// the database does. Test doubles have no sessions.
const replicaOf = (d1: D1Database): D1Database | null =>
  typeof d1.withSession === "function"
    ? (d1.withSession("first-unconstrained") as unknown as D1Database)
    : null;

export const sessionOwner = Effect.fnUntraced(function* (
  d1: D1Database,
  workosUserId: string,
  emailVerified: boolean,
  at?: number
): Effect.fn.Return<ResolvedOwner, GlobalDatabaseFailed> {
  const now = at ?? (yield* Clock.currentTimeMillis);
  const cached = emailVerified ? owners.get(workosUserId) : undefined;
  if (cached && now - cached.at < OWNER_TTL_MS) {
    return { status: "ok", teakUserId: cached.teakUserId };
  }
  return yield* ownerFromD1(d1, workosUserId, emailVerified, now).pipe(
    Effect.catch((failed) =>
      cached && now - cached.at < OWNER_OUTAGE_TTL_MS
        ? Effect.as(
            Effect.logWarning("[auth] D1 unavailable, using a known owner", {
              error: failed.cause,
            }),
            { status: "ok", teakUserId: cached.teakUserId } as const
          )
        : Effect.fail(failed)
    )
  );
});

const ownerFromD1 = Effect.fnUntraced(function* (
  d1: D1Database,
  workosUserId: string,
  emailVerified: boolean,
  now: number
): Effect.fn.Return<ResolvedOwner, GlobalDatabaseFailed> {
  const replica = replicaOf(d1);
  const fromReplica = replica
    ? yield* resolveSessionOwner(
        globalHandle(replica),
        workosUserId,
        emailVerified
      )
    : null;
  const owner =
    fromReplica?.status === "ok"
      ? fromReplica
      : yield* resolveSessionOwner(
          globalHandle(d1),
          workosUserId,
          emailVerified
        );
  if (owner.status === "ok" && emailVerified) {
    remember(workosUserId, owner.teakUserId, now);
  } else {
    owners.delete(workosUserId);
  }
  return owner;
});
