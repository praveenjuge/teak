import { randomUUID } from "node:crypto";
import { join } from "node:path";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import {
  Cause,
  Clock,
  Data,
  Effect,
  Exit,
  FileSystem,
  type Layer,
  Option,
} from "effect";
import { isPlatformError } from "effect/PlatformError";

// One process at a time may change the stored sign-in. The lock is a private
// directory holding owner.json ({pid, nonce}); a contender waits while its
// owner lives, reclaims it only once the owner's process is gone, and fails
// closed on anything it can't be sure of: a link, loose permissions, another
// user's entry, or metadata it can't read.

interface Owner {
  nonce: string;
  pid: number;
}

/** Something about the lock that isn't safe or certain; never retried. */
export class CredentialLockError extends Data.TaggedError(
  "CredentialLockError"
)<{ readonly message: string }> {}

/** A lock entry that disappeared while it was looked at; callers retry. */
class LockEntryMissing extends Data.TaggedError("LockEntryMissing")<{
  readonly path: string;
}> {}

const uncertain = () =>
  new CredentialLockError({
    message:
      "Credential lock ownership is uncertain; inspect the lock before retrying.",
  });
const unsafe = () =>
  new CredentialLockError({ message: "Unsafe credential lock." });
const timedOut = () =>
  new CredentialLockError({
    message:
      "Timed out waiting for credential lock; inspect uncertain ownership before retrying.",
  });

const systemReason = (error: unknown) =>
  isPlatformError(error) && error.reason._tag !== "BadArgument"
    ? error.reason._tag
    : undefined;

const isMissing = (error: unknown) =>
  error instanceof LockEntryMissing || systemReason(error) === "NotFound";
const isTaken = (error: unknown) => systemReason(error) === "AlreadyExists";

/** The lock directory or a file in it, refused unless private and plain. */
const inspect = Effect.fnUntraced(function* (path: string, directory: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const stat = yield* fs.lstat(path);
  const links = Option.getOrElse(stat.nlink, () => 1n);
  // lstat can resolve a file just before a concurrent unlink (an owner
  // releasing) and then report the inode with no links left. The path is gone,
  // so report it as missing and let callers retry; hard links stay unsafe.
  if (!directory && links === 0n) {
    return yield* new LockEntryMissing({ path });
  }
  const uid = Option.getOrUndefined(stat.uid);
  if (
    stat.type === "SymbolicLink" ||
    stat.type !== (directory ? "Directory" : "File") ||
    (process.platform !== "win32" &&
      (stat.mode % 0o100 !== 0 || uid !== process.getuid?.())) ||
    (!directory && (links !== 1n || Number(stat.size) > 1024))
  ) {
    return yield* unsafe();
  }
  return stat;
});

type Stat = FileSystem.File.Info;

const sameDirectory = (a: Stat, b: Stat) =>
  a.dev === b.dev &&
  Option.getOrUndefined(a.ino) === Option.getOrUndefined(b.ino);

const sameOwner = (a: Owner, b: Owner) =>
  a.pid === b.pid && a.nonce === b.nonce;

const readOwner = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file);
  const value = yield* Effect.try({
    try: () => JSON.parse(text) as Partial<Owner>,
    catch: uncertain,
  });
  if (
    !Number.isSafeInteger(value.pid) ||
    (value.pid ?? 0) <= 0 ||
    typeof value.nonce !== "string" ||
    !/^[a-f0-9-]{36}$/.test(value.nonce)
  ) {
    return yield* uncertain();
  }
  return value as Owner;
});

const ownerAt = Effect.fnUntraced(function* (path: string) {
  yield* inspect(join(path, "owner.json"), false);
  return yield* readOwner(join(path, "owner.json"));
});

/** Whether a process is gone. EPERM proves it exists; anything else is unsure. */
const dead = (pid: number) =>
  Effect.suspend(() => {
    try {
      process.kill(pid, 0);
      return Effect.succeed(false);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ESRCH") {
        return Effect.succeed(true);
      }
      return code === "EPERM"
        ? Effect.succeed(false)
        : Effect.fail(uncertain());
    }
  });

declare const lockPathBrand: unique symbol;
export type CredentialLockPath = string & { [lockPathBrand]: true };
export const credentialLockPath = (directory: string, account: string) =>
  join(directory, `credentials-${account}.lock`) as CredentialLockPath;

// Written under a temporary name, then renamed, so a contender never reads
// half of it.
const publishOwner = Effect.fnUntraced(function* (
  path: CredentialLockPath,
  owner: Owner
) {
  const fs = yield* FileSystem.FileSystem;
  const temporary = join(path, `owner-${owner.nonce}.tmp`);
  yield* fs.writeFileString(temporary, JSON.stringify(owner), {
    flag: "wx",
    mode: 0o600,
  });
  yield* fs.rename(temporary, join(path, "owner.json"));
});

const pause = Effect.sleep("25 millis");

const pastDeadline = (deadline: number) =>
  Effect.map(Clock.currentTimeMillis, (now) => now >= deadline);

/**
 * Removes a dead owner's lock. One contender at a time holds a claim marker
 * beside the lock; it removes the lock only if it is still the same directory
 * with the same owner, and that owner is still gone.
 */
const tryReclaimDeadOwner = Effect.fnUntraced(function* (
  path: CredentialLockPath,
  before: Stat,
  previous: Owner,
  owner: Owner,
  deadline: number
) {
  const fs = yield* FileSystem.FileSystem;
  const marker = `${path}.reclaim-${previous.nonce}`;
  const reclaiming = yield* fs.lstat(join(path, "reclaim.json")).pipe(
    Effect.as(true),
    Effect.catchIf(isMissing, () => Effect.succeed(false))
  );
  if (reclaiming) {
    return yield* uncertain();
  }
  const claimed = yield* fs
    .writeFileString(marker, JSON.stringify(owner), { flag: "wx", mode: 0o600 })
    .pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => isTaken(error) || isMissing(error),
        () => Effect.succeed(false)
      )
    );
  if (!claimed) {
    if (yield* pastDeadline(deadline)) {
      return yield* uncertain();
    }
    return yield* pause;
  }
  const claimStat = yield* inspect(marker, false);
  const releaseClaim = Effect.gen(function* () {
    if (!sameDirectory(claimStat, yield* inspect(marker, false))) {
      return yield* uncertain();
    }
    if (!sameOwner(owner, yield* readOwner(marker))) {
      return yield* uncertain();
    }
    yield* fs.remove(marker);
  });
  const reclaim = Effect.gen(function* () {
    if (
      sameDirectory(before, yield* inspect(path, true)) &&
      sameOwner(previous, yield* ownerAt(path)) &&
      (yield* dead(previous.pid))
    ) {
      yield* fs.remove(join(path, "owner.json"));
      yield* fs.remove(path);
    }
  });
  yield* finallyThen(reclaim, releaseClaim);
});

/** `try { work } finally { after }`: after's failure wins, as a throw would. */
const finallyThen = <A, E, R, E2, R2>(
  work: Effect.Effect<A, E, R>,
  after: Effect.Effect<void, E2, R2>
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(restore(work));
      yield* after;
      return yield* exit;
    })
  );

const acquire = Effect.fnUntraced(function* (
  path: CredentialLockPath,
  owner: Owner,
  deadline: number
) {
  const fs = yield* FileSystem.FileSystem;
  while (true) {
    const acquired = yield* fs.makeDirectory(path, { mode: 0o700 }).pipe(
      Effect.andThen(inspect(path, true)),
      Effect.tap(() => publishOwner(path, owner)),
      Effect.map(Option.some),
      Effect.catchIf(isTaken, () => Effect.succeedNone)
    );
    if (Option.isSome(acquired)) {
      return acquired.value;
    }
    if (yield* pastDeadline(deadline)) {
      return yield* timedOut();
    }
    const reclaimed = yield* Effect.gen(function* () {
      const before = yield* inspect(path, true);
      const previous = yield* ownerAt(path);
      if (yield* dead(previous.pid)) {
        yield* tryReclaimDeadOwner(path, before, previous, owner, deadline);
        return true;
      }
      return false;
    }).pipe(Effect.catchIf(isMissing, () => Effect.succeed(false)));
    if (reclaimed) {
      continue;
    }
    if (yield* pastDeadline(deadline)) {
      return yield* timedOut();
    }
    yield* pause;
  }
});

/**
 * Runs `work` while holding the lock at `path`, waiting up to `timeoutMs`
 * for it. The lock is released after the work, failed or not; a lock that
 * is no longer this process's fails as uncertain instead.
 */
export const credentialLock = <A, E, R>(
  path: CredentialLockPath,
  work: Effect.Effect<A, E, R>,
  timeoutMs = 30_000
) =>
  Effect.gen(function* () {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      return yield* new CredentialLockError({
        message: "Invalid credential lock timeout.",
      });
    }
    const fs = yield* FileSystem.FileSystem;
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;
    const owner: Owner = { pid: process.pid, nonce: randomUUID() };
    const acquired = yield* acquire(path, owner, deadline);
    const release = Effect.gen(function* () {
      if (
        !(
          sameDirectory(acquired, yield* inspect(path, true)) &&
          sameOwner(owner, yield* ownerAt(path))
        )
      ) {
        return yield* uncertain();
      }
      yield* fs.remove(join(path, "owner.json"));
      yield* fs.remove(path);
    });
    return yield* finallyThen(work, release);
  });

/**
 * The lock for Promise code: rejects with what failed as it is (the work's
 * own error, a CredentialLockError or the file system's error).
 */
export const withCredentialLock = async <T>(
  path: CredentialLockPath,
  work: () => Promise<T>,
  timeoutMs = 30_000,
  fileSystem: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer
): Promise<T> => {
  const exit = await Effect.runPromiseExit(
    credentialLock(
      path,
      Effect.tryPromise({ try: work, catch: (error) => error }),
      timeoutMs
    ).pipe(Effect.provide(fileSystem))
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  throw Cause.squash(exit.cause);
};
