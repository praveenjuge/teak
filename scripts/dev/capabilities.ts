import { connect } from "node:net";
import {
  Data,
  Effect,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
  SemVer,
} from "effect";
import { Digest } from "effect/crypto";
import { loadTargetEnv } from "../env/env-loader.ts";
import type { SupportedTarget } from "../env/env-targets.ts";
import { runCommand } from "./proc.ts";
import { isPortInUse, type WorktreePorts } from "./worktree-env.ts";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

/** package.json doesn't pin the runtimes the way setup needs. */
export class PinnedVersionsInvalid extends Data.TaggedError(
  "PinnedVersionsInvalid"
)<{ readonly message: string }> {}

export type VersionStatus = "ok" | "warn" | "mismatch";

/** Same version: ok; same major.minor: warn (patch drift); else mismatch. */
export const checkRuntimeVersion = (
  actual: string,
  required: string
): VersionStatus => {
  const have = SemVer.parse(actual.replace(/^v/, ""));
  const want = SemVer.parse(required);
  if (Result.isFailure(have) || Result.isFailure(want)) {
    return "mismatch";
  }
  if (SemVer.equals(have.success, want.success)) {
    return "ok";
  }
  return have.success.major === want.success.major &&
    have.success.minor === want.success.minor
    ? "warn"
    : "mismatch";
};

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

export const requiredNodeVersion = (
  engines: unknown,
  packageManager: string
): Result.Result<string, PinnedVersionsInvalid> => {
  const node = (engines as { node?: unknown } | undefined)?.node;
  if (typeof node !== "string" || !EXACT_VERSION.test(node.trim())) {
    return Result.fail(
      new PinnedVersionsInvalid({
        message: `package.json engines.node must pin an exact version (found ${JSON.stringify(node)} alongside ${packageManager})`,
      })
    );
  }
  return Result.succeed(node.trim());
};

/**
 * System Node version. Bun's process.version reports Bun's Node
 * compatibility instead, so the real toolchain needs a subprocess.
 */
export const readNodeVersion = runCommand(["node", "--version"], {
  cwd: ROOT,
  timeoutMs: 10_000,
}).pipe(
  Effect.map((result) => {
    const match = /^v(\d+\.\d+\.\d+)/.exec(result.stdout.trim());
    return result.exitCode === 0 && match?.[1]
      ? Option.some(match[1])
      : Option.none<string>();
  }),
  Effect.orElseSucceed(() => Option.none<string>())
);

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    engines: Schema.optional(Schema.Unknown),
    packageManager: Schema.optional(Schema.String),
  })
);

/** The Bun and Node versions package.json pins. */
export const readPinnedVersions = Effect.fn("readPinnedVersions")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const packageJson = yield* fs
    .readFileString(path.join(root, "package.json"))
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(PackageJson)),
      Effect.mapError(
        (cause) =>
          new PinnedVersionsInvalid({
            message: `Couldn't read package.json: ${cause.message}`,
          })
      )
    );
  if (!packageJson.packageManager) {
    return yield* new PinnedVersionsInvalid({
      message: "packageManager is not pinned in package.json",
    });
  }
  const bun = packageJson.packageManager.replace(/^bun@/, "");
  if (!EXACT_VERSION.test(bun)) {
    return yield* new PinnedVersionsInvalid({
      message: `Unsupported packageManager "${packageJson.packageManager}" (expected bun@x.y.z)`,
    });
  }
  const node = yield* Effect.fromResult(
    requiredNodeVersion(packageJson.engines, packageJson.packageManager)
  );
  return { bun, node };
});

export interface RuntimeVersionCheck {
  detail?: string;
  id: string;
  ok: boolean;
  remediation?: string[];
  severity: "error" | "warn";
}

const versionCheck = (
  id: string,
  label: string,
  actual: string,
  pinned: string
): RuntimeVersionCheck => {
  const status = checkRuntimeVersion(actual, pinned);
  if (status === "ok") {
    return {
      detail: `${label} ${actual} matches pinned ${pinned}`,
      id,
      ok: true,
      severity: "error",
    };
  }
  if (status === "warn") {
    return {
      detail: `${label} ${actual} drifts from pinned ${pinned} (patch only)`,
      id,
      ok: true,
      severity: "warn",
    };
  }
  return {
    detail: `${label} ${actual} does not match pinned ${pinned}`,
    id,
    ok: false,
    remediation: [`Install ${label} ${pinned} and re-run`],
    severity: "error",
  };
};

export const checkBunVersion = (root: string = ROOT) =>
  readPinnedVersions(root).pipe(
    Effect.map(
      (pinned): RuntimeVersionCheck =>
        versionCheck("bun-version", "Bun", Bun.version, pinned.bun)
    ),
    Effect.catchTag("PinnedVersionsInvalid", () =>
      Effect.succeed<RuntimeVersionCheck>({
        id: "bun-version",
        ok: false,
        severity: "error",
        detail: "packageManager is not pinned in package.json",
        remediation: ["Pin packageManager to bun@x.y.z"],
      })
    )
  );

export const checkNodeVersion = Effect.fn("checkNodeVersion")(function* (
  root: string = ROOT
) {
  const pinned = yield* readPinnedVersions(root).pipe(
    Effect.map((versions) => Option.some(versions.node)),
    Effect.catchTag("PinnedVersionsInvalid", () => Effect.succeedNone)
  );
  if (Option.isNone(pinned)) {
    return {
      id: "node-version",
      ok: false,
      severity: "error",
      detail: "engines.node is not pinned in package.json",
      remediation: ["Pin engines.node to an exact version in package.json"],
    } satisfies RuntimeVersionCheck;
  }
  const actual = yield* readNodeVersion;
  if (Option.isNone(actual)) {
    return {
      id: "node-version",
      ok: false,
      severity: "error",
      detail: "Node.js is not installed",
      remediation: [`Install Node ${pinned.value} and re-run`],
    } satisfies RuntimeVersionCheck;
  }
  return versionCheck("node-version", "Node", `v${actual.value}`, pinned.value);
});

const installStampPath = (path: Path.Path, root: string) =>
  path.join(root, "node_modules", ".teak-install");

/** The sha256 of bun.lock, hex; None without one. */
const lockHash = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const lock = yield* fs
    .readFile(path.join(root, "bun.lock"))
    .pipe(Effect.option);
  return Option.isNone(lock)
    ? Option.none<string>()
    : Option.some(yield* digest.digestHex(Digest.sha256, lock.value));
});

/** Whether node_modules was installed by setup for this exact bun.lock. */
export const isInstallStale = Effect.fn("isInstallStale")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stamp = yield* fs
    .readFileString(installStampPath(path, root))
    .pipe(Effect.option);
  const hash = yield* lockHash(root);
  return (
    Option.isNone(stamp) || Option.isNone(hash) || stamp.value !== hash.value
  );
});

/** Records that node_modules matches this bun.lock. */
export const markInstallFresh = Effect.fn("markInstallFresh")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hash = yield* lockHash(root);
  if (Option.isSome(hash)) {
    yield* fs.writeFileString(installStampPath(path, root), hash.value);
  }
});

export const checkTcp = (host: string, port: number, timeoutMs = 2000) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ host, port });
    const done = (reachable: boolean): void => {
      socket.destroy();
      resume(Effect.succeed(reachable));
    };
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.setTimeout(timeoutMs);
    return Effect.sync(() => socket.destroy());
  });

const isWritable = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.access(path, { writable: true }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    );
  });

export interface FilesystemCapability {
  path: string;
  writable: boolean;
}

export interface NetworkCapability {
  host: string;
  port: number;
  purpose: string;
  reachable: boolean | null;
  required: boolean;
}

export interface ToolingCapability {
  actual: string;
  name: string;
  required: string;
  status: VersionStatus | "missing";
}

export interface PortCapability {
  free: boolean | null;
  port: number;
  purpose: string;
}

export interface Capabilities {
  filesystem: FilesystemCapability[];
  network: NetworkCapability[];
  plannedWrites: string[];
  ports: PortCapability[];
  tooling: ToolingCapability[];
}

export const plannedWritesFor = Effect.fnUntraced(function* (
  target: SupportedTarget,
  root: string
) {
  const writes: string[] = [];
  if (yield* isInstallStale(root)) {
    writes.push("node_modules/ (bun ci)");
  }
  const loaded = yield* loadTargetEnv(target, root);
  for (const file of loaded.files) {
    if (!file.exists) {
      writes.push(`${file.path} (generate)`);
    }
  }
  return writes;
});

export const planCapabilities = Effect.fn("planCapabilities")(
  function* (options: {
    checkNetwork: boolean;
    root: string;
    target: SupportedTarget;
    worktree: WorktreePorts;
  }) {
    const { root, target, worktree } = options;
    const path = yield* Path.Path;
    const pinned = yield* readPinnedVersions(root);
    const bunStatus = checkRuntimeVersion(Bun.version, pinned.bun);
    const nodeActual = Option.getOrUndefined(yield* readNodeVersion);
    const nodeStatus: VersionStatus | "missing" = nodeActual
      ? checkRuntimeVersion(nodeActual, pinned.node)
      : "missing";
    const stale = yield* isInstallStale(root);

    const network: NetworkCapability[] = [
      {
        host: "registry.npmjs.org",
        port: 443,
        purpose: "bun ci (only when node_modules is stale)",
        required: stale,
        reachable: null,
      },
    ];
    if (options.checkNetwork) {
      for (const entry of network) {
        entry.reachable = entry.required
          ? yield* checkTcp(entry.host, entry.port)
          : null;
      }
    }

    const ports: PortCapability[] = [
      { port: worktree.web, purpose: "web app", free: null },
      { port: worktree.docs, purpose: "docs site", free: null },
      { port: worktree.extension, purpose: "extension dev server", free: null },
    ];
    for (const entry of ports) {
      entry.free = !(yield* isPortInUse(entry.port));
    }

    const capabilities: Capabilities = {
      filesystem: [
        {
          path: "node_modules/",
          writable:
            (yield* isWritable(path.join(root, "node_modules"))) ||
            (yield* isWritable(root)),
        },
        {
          path: "apps/*/.env.local",
          writable: yield* isWritable(path.join(root, "apps")),
        },
      ],
      network,
      tooling: [
        {
          name: "bun",
          required: pinned.bun,
          actual: Bun.version,
          status: bunStatus,
        },
        {
          name: "node",
          required: pinned.node,
          actual: nodeActual ? `v${nodeActual}` : "missing",
          status: nodeStatus,
        },
      ],
      ports,
      plannedWrites: yield* plannedWritesFor(target, root),
    };
    return capabilities;
  }
);
