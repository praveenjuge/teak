import { connect, createServer } from "node:net";
import {
  Data,
  Effect,
  FileSystem,
  Option,
  Path,
  Schedule,
  Schema,
} from "effect";
import deployments from "../deployments.json" with { type: "json" };
import { runCommand } from "./proc.ts";

export interface WorktreePorts {
  coreWorker: number;
  coreWorkerInspector: number;
  docs: number;
  emulator: number;
  emulatorUpstream: number;
  extension: number;
  namespace: string;
  namespaced: boolean;
  siteUrl: string;
  web: number;
}

// The main checkout's ports are deployment facts (scripts/deployments.json).
// Files that can't import them, such as package.json scripts and docs, are
// checked against them in scripts/repo/deployment-facts.test.ts.
export const MAIN_PORTS: Readonly<
  Omit<WorktreePorts, "namespace" | "namespaced" | "siteUrl">
> = deployments.mainCheckoutPorts;

export const MAIN_SITE_URL = `http://localhost:${MAIN_PORTS.web}`;

const SLOT_COUNT = 40;
const SLOT_STRIDE = 100;
const SLOT_BASE = 4000;

export const stackPorts = (ports: WorktreePorts): number[] => [
  ports.web,
  ports.docs,
  ports.extension,
  ports.emulator,
  ports.emulatorUpstream,
  ports.coreWorker,
  ports.coreWorkerInspector,
];

// Slots that would reuse a main checkout port, a port macOS keeps open for
// the AirPlay Receiver (5000 and 7000), or one fetch refuses to connect to
// (6000, X11) are never leased.
const RESERVED_PORTS = new Set([
  ...stackPorts({
    ...MAIN_PORTS,
    namespace: "main",
    namespaced: false,
    siteUrl: MAIN_SITE_URL,
  }),
  5000,
  6000,
  7000,
]);

export const hashPath = (path: string): number => {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < path.length; i++) {
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a requires it
    hash ^= path.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a requires it
  return hash >>> 0;
};

export const mainWorktreePorts = (): WorktreePorts => ({
  namespace: "main",
  namespaced: false,
  ...MAIN_PORTS,
  siteUrl: MAIN_SITE_URL,
});

export const slotPorts = (slot: number): WorktreePorts => {
  const web = SLOT_BASE + slot * SLOT_STRIDE;
  return {
    namespace: `wt-${slot}`,
    namespaced: true,
    web,
    docs: web + 1,
    extension: web + 2,
    emulator: web + 20,
    emulatorUpstream: web + 21,
    coreWorker: web + 22,
    coreWorkerInspector: web + 23,
    siteUrl: `http://localhost:${web}`,
  };
};

export const isUsableSlot = (slot: number): boolean =>
  Number.isInteger(slot) &&
  slot >= 0 &&
  slot < SLOT_COUNT &&
  stackPorts(slotPorts(slot)).every((port) => !RESERVED_PORTS.has(port));

/** Every slot is leased or has a busy port. */
export class NoFreeSlot extends Data.TaggedError("NoFreeSlot")<{
  readonly message: string;
}> {}

/** The shared lease lock stayed taken, or the lease file couldn't be written. */
export class WorktreeLeaseFailed extends Data.TaggedError(
  "WorktreeLeaseFailed"
)<{ readonly message: string; readonly cause?: unknown }> {}

export const pickSlot = Effect.fnUntraced(function* <E, R>(
  root: string,
  leases: Record<string, number>,
  isBusy: (slot: number) => Effect.Effect<boolean, E, R>
) {
  const existing = leases[root];
  if (existing !== undefined && isUsableSlot(existing)) {
    return existing;
  }
  const taken = new Set(
    Object.entries(leases).flatMap(([path, slot]) =>
      path === root ? [] : [slot]
    )
  );
  const start = hashPath(root) % SLOT_COUNT;
  for (let i = 0; i < SLOT_COUNT; i++) {
    const slot = (start + i) % SLOT_COUNT;
    if (isUsableSlot(slot) && !taken.has(slot) && !(yield* isBusy(slot))) {
      return slot;
    }
  }
  return yield* new NoFreeSlot({
    message: `All ${SLOT_COUNT} worktree port slots are leased or busy. Remove worktrees you no longer need (git worktree remove) and re-run.`,
  });
});

const accepts = (port: number, host: string) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ port, host });
    const finish = (open: boolean) => {
      socket.destroy();
      resume(Effect.succeed(open));
    };
    socket.setTimeout(300, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    return Effect.sync(() => socket.destroy());
  });

const bindFails = (port: number, host?: string): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || host) {
        resume(Effect.succeed(true));
        return;
      }
      // Hosts without IPv6 (cloud VMs) can't bind Bun's default "::"
      // wildcard, so check the IPv4 wildcard instead.
      resume(bindFails(port, "0.0.0.0"));
    });
    server.once("listening", () =>
      server.close(() => resume(Effect.succeed(false)))
    );
    server.listen(port, host);
    return Effect.sync(() => server.close());
  });

/**
 * True when anything listens on the port. Both checks are needed: a wildcard
 * listener on macOS doesn't block binding 127.0.0.1, and a loopback-only
 * listener may not answer on the other address family.
 */
export const isPortInUse = (port: number): Effect.Effect<boolean> =>
  accepts(port, "127.0.0.1").pipe(
    Effect.flatMap((open) =>
      open ? Effect.succeed(true) : accepts(port, "::1")
    ),
    Effect.flatMap((open) => (open ? Effect.succeed(true) : bindFails(port)))
  );

const anyPortInUse = (ports: number[]) =>
  Effect.findFirst(ports, isPortInUse).pipe(Effect.map(Option.isSome));

/** `git <args>` in `root`, trimmed; None when git is missing or fails. */
const git = (root: string, args: string[]) =>
  runCommand(["git", ...args], { cwd: root, timeoutMs: 10_000 }).pipe(
    Effect.map((result) =>
      result.exitCode === 0 ? Option.some(result.stdout.trim()) : Option.none()
    ),
    Effect.orElseSucceed(() => Option.none<string>())
  );

const LEASE_FILE = "teak-worktree-slots.json";

const Leases = Schema.Record(Schema.String, Schema.Int);
const decodeLeases = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

/** The lease file's valid entries; a missing or corrupt file leases nothing. */
const readLeases = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(path)
    .pipe(Effect.orElseSucceed(() => "{}"));
  const parsed = Option.getOrElse(decodeLeases(text), () => ({}));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(parsed).filter(([, value]) => Schema.is(Schema.Int)(value))
  ) as typeof Leases.Type;
});

/**
 * Runs `work` holding the lease lock (a directory beside the leases): one
 * checkout at a time picks a slot. A lock older than 30 seconds was left by
 * a crashed run and is broken; waiting gives up after 10 seconds.
 */
const withLock = <A, E, R>(dir: string, work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lock = path.join(dir, "teak-worktree-slots.lock");
    const take = Effect.gen(function* () {
      const taken = yield* fs.makeDirectory(lock).pipe(
        Effect.as(true),
        Effect.catchReason("PlatformError", "AlreadyExists", () =>
          Effect.succeed(false)
        )
      );
      if (taken) {
        return;
      }
      const age = yield* fs.stat(lock).pipe(
        Effect.map((info) =>
          Option.match(info.mtime, {
            onNone: () => 0,
            onSome: (mtime) => Date.now() - mtime.getTime(),
          })
        ),
        Effect.orElseSucceed(() => 0)
      );
      if (age > 30_000) {
        yield* fs.remove(lock, { recursive: true, force: true });
      }
      return yield* new WorktreeLeaseFailed({
        message: `Timed out waiting for ${lock}`,
      });
    });
    yield* take.pipe(
      Effect.retry({
        schedule: Schedule.spaced("100 millis"),
        while: (error) => error._tag === "WorktreeLeaseFailed",
        times: 100,
      })
    );
    return yield* work.pipe(
      Effect.ensuring(
        fs.remove(lock, { recursive: true, force: true }).pipe(Effect.ignore)
      )
    );
  });

const leaseSlot = Effect.fnUntraced(function* (
  root: string,
  commonDir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* withLock(
    commonDir,
    Effect.gen(function* () {
      const file = path.join(commonDir, LEASE_FILE);
      const leases: Record<string, number> = {};
      for (const [checkout, slot] of Object.entries(yield* readLeases(file))) {
        if (
          yield* fs.exists(checkout).pipe(Effect.orElseSucceed(() => false))
        ) {
          leases[checkout] = slot;
        }
      }
      const slot = yield* pickSlot(root, leases, (candidate) =>
        anyPortInUse(stackPorts(slotPorts(candidate)))
      );
      leases[root] = slot;
      yield* fs.writeFileString(file, `${JSON.stringify(leases, null, 2)}\n`);
      return slot;
    })
  );
});

/**
 * This checkout's ports: the main checkout's own, or a leased slot for a
 * linked worktree (git worktree add).
 */
export const resolveWorktree = Effect.fn("resolveWorktree")(function* (
  root: string
) {
  const path = yield* Path.Path;
  const list = yield* git(root, ["worktree", "list", "--porcelain"]);
  // The first entry is the main checkout; without git, assume main.
  const main = Option.getOrUndefined(list)
    ?.split("\n")
    .find((line) => line.startsWith("worktree "))
    ?.slice("worktree ".length)
    .trim();
  if (!main || path.resolve(main) === path.resolve(root)) {
    return mainWorktreePorts();
  }
  const commonDir = yield* git(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (Option.isNone(commonDir)) {
    return yield* new WorktreeLeaseFailed({
      message: "Could not find the shared git directory for this worktree",
    });
  }
  return slotPorts(yield* leaseSlot(path.resolve(root), commonDir.value));
});
