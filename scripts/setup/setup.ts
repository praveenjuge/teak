#!/usr/bin/env bun
// `bun run setup` (through scripts/lib/launch.ts, which installs packages
// first when node_modules has none).
import { Console, Data, Effect, Option } from "effect";
import {
  type Capabilities,
  checkRuntimeVersion,
  isInstallStale,
  markInstallFresh,
  planCapabilities,
  readNodeVersion,
  readPinnedVersions,
} from "../dev/capabilities.ts";
import { runCommand } from "../dev/proc.ts";
import { resolveWorktree, type WorktreePorts } from "../dev/worktree-env.ts";
import { isSupportedTarget, type SupportedTarget } from "../env/env-targets.ts";
import { runScript } from "../lib/runtime.ts";
import { installAgentSkills } from "./agent-skills.ts";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

export const SETUP_VERSION = 1;

export interface SetupCheck {
  detail?: string;
  id: string;
  ok: boolean;
  remediation?: string[];
  severity: "error" | "warn";
}

export interface SetupOptions {
  check: boolean;
  json: boolean;
  target: string;
}

export interface SetupReport {
  capabilities?: Capabilities;
  checks: SetupCheck[];
  mode: "check" | "run";
  ok: boolean;
  profile: string;
  target: string;
  version: number;
  worktree: WorktreePorts | null;
}

export const SETUP_USAGE =
  "Usage: bun run setup [--target web|docs|cli|extension|core-worker] [--check] [--json]";

/** `--help`, or an argument setup doesn't take. */
export class SetupUsage extends Data.TaggedError("SetupUsage")<{
  readonly message: string;
}> {}

export const parseSetupArgs = (
  argv: string[]
): Effect.Effect<SetupOptions, SetupUsage> =>
  Effect.try({
    try: () => parseArgv(argv),
    catch: (error) =>
      new SetupUsage({
        message: error instanceof Error ? error.message : String(error),
      }),
  });

const parseArgv = (argv: string[]): SetupOptions => {
  let target = "web";
  let check = false;
  let json = false;
  const args = argv.slice(2);
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === "--check") {
      check = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--target") {
      const value = args[++i];
      if (!value) {
        throw new Error("Missing value for --target");
      }
      target = value;
    } else if (arg === "--help" || arg === "-h") {
      throw new Error("help");
    } else {
      throw new Error(`Unknown argument "${arg}" (${SETUP_USAGE})`);
    }
    i++;
  }
  return { target, check, json };
};

const reportWith = (
  partial: Partial<SetupReport> & { checks: SetupCheck[] }
): SetupReport => ({
  version: SETUP_VERSION,
  target: "web",
  profile: "local",
  mode: "run",
  worktree: null,
  ...partial,
  ok: !partial.checks.some((check) => !check.ok && check.severity === "error"),
});

/**
 * The pinned Bun and Node, then the packages: `bun ci` when node_modules
 * wasn't installed from this bun.lock (`checkOnly` only reports it).
 */
export const prepareCheckout = Effect.fn("prepareCheckout")(function* (
  root: string,
  checkOnly: boolean
) {
  const checks: SetupCheck[] = [];
  const failed = (check: SetupCheck) => ({
    checks: [...checks, check],
    ok: false,
  });
  const pinnedOrFailure = yield* readPinnedVersions(root).pipe(Effect.result);
  if (pinnedOrFailure._tag === "Failure") {
    return failed({
      id: "setup-runtime-pins",
      ok: false,
      severity: "error",
      detail: pinnedOrFailure.failure.message,
      remediation: ["Restore packageManager and engines.node in package.json"],
    });
  }
  const pinned = pinnedOrFailure.success;

  const bunStatus = checkRuntimeVersion(Bun.version, pinned.bun);
  checks.push({
    id: "setup-runtime-bun",
    ok: bunStatus !== "mismatch",
    severity: "error",
    detail:
      bunStatus === "ok"
        ? `Bun ${Bun.version} matches pinned ${pinned.bun}`
        : `Bun ${Bun.version} ${bunStatus === "warn" ? `drifts from pinned ${pinned.bun} (patch only)` : `does not match pinned ${pinned.bun}`}`,
    ...(bunStatus === "mismatch"
      ? { remediation: [`Install Bun ${pinned.bun} and re-run`] }
      : {}),
  });
  const nodeActual = Option.getOrNull(yield* readNodeVersion);
  const nodeStatus =
    nodeActual === null
      ? "missing"
      : checkRuntimeVersion(nodeActual, pinned.node);
  const nodeLabel = nodeActual ? `v${nodeActual}` : "missing";
  let nodeDetail = `Node ${nodeLabel} does not match pinned ${pinned.node}`;
  if (nodeStatus === "ok") {
    nodeDetail = `Node ${nodeLabel} matches pinned ${pinned.node}`;
  } else if (nodeStatus === "warn") {
    nodeDetail = `Node ${nodeLabel} drifts from pinned ${pinned.node} (patch only)`;
  }
  checks.push({
    id: "setup-runtime-node",
    ok: nodeStatus !== "mismatch" && nodeStatus !== "missing",
    severity: "error",
    detail: nodeDetail,
    ...(nodeStatus === "ok" || nodeStatus === "warn"
      ? {}
      : {
          remediation: [`Install Node ${pinned.node} and re-run`],
        }),
  });
  if (checks.some((check) => !check.ok)) {
    return { checks, ok: false };
  }

  if (!(yield* isInstallStale(root))) {
    checks.push({
      id: "setup-dependencies",
      ok: true,
      severity: "error",
      detail: "node_modules was installed from this bun.lock",
    });
    return { checks, ok: true };
  }
  if (checkOnly) {
    checks.push({
      id: "setup-dependencies",
      ok: true,
      severity: "error",
      detail: "node_modules is stale (would run bun ci)",
    });
    return { checks, ok: true };
  }
  const install = yield* runCommand(["bun", "ci"], {
    cwd: root,
    timeoutMs: 300_000,
  });
  if (install.exitCode !== 0) {
    return failed({
      id: "setup-dependencies",
      ok: false,
      severity: "error",
      detail: `bun ci failed: ${install.stderr.trim().split("\n").pop() || "unknown error"}`,
      remediation: ["Fix the install error above and re-run bun run setup"],
    });
  }
  const marked = yield* markInstallFresh(root).pipe(Effect.result);
  if (marked._tag === "Failure") {
    return failed({
      id: "setup-dependencies",
      ok: false,
      severity: "error",
      detail: `bun ci succeeded but the install could not be marked fresh: ${marked.failure.message}`,
      remediation: ["Check node_modules permissions and re-run bun run setup"],
    });
  }
  checks.push({
    id: "setup-dependencies",
    ok: true,
    severity: "error",
    detail: "dependencies installed with bun ci",
  });
  return { checks, ok: true };
});

export const runSetup = Effect.fn("runSetup")(function* (
  target: SupportedTarget,
  checkOnly: boolean,
  root: string = ROOT
) {
  const worktree = yield* resolveWorktree(root);
  const prepared = yield* prepareCheckout(root, checkOnly);
  const skills = yield* installAgentSkills(root, checkOnly).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        ok: false,
        detail: `couldn't check the skills: ${error.message}`,
      })
    )
  );
  const report = reportWith({
    target,
    profile: "local",
    worktree,
    mode: checkOnly ? "check" : "run",
    checks: [
      ...prepared.checks,
      {
        id: "setup-agent-skills",
        ok: skills.ok,
        severity: "error",
        detail: skills.detail,
        ...(skills.ok
          ? {}
          : { remediation: ["Check the network and re-run bun run setup"] }),
      },
    ],
  });
  if (checkOnly && prepared.ok) {
    report.capabilities = yield* planCapabilities({
      checkNetwork: true,
      root,
      target,
      worktree,
    });
  }
  return report;
});

export const describeReport = (
  report: SetupReport,
  checkOnly: boolean
): string => {
  const lines = [
    `\nTeak setup (target: ${report.target}, worktree: ${report.worktree?.namespace ?? "main"})`,
  ];
  for (const check of report.checks) {
    let mark = "✗";
    if (check.ok) {
      mark = check.severity === "warn" ? "~" : "✓";
    }
    lines.push(`  ${mark} ${check.id}: ${check.detail ?? ""}`);
    for (const line of check.remediation ?? []) {
      lines.push(`      → ${line}`);
    }
  }
  if (!report.ok) {
    lines.push("setup failed: see failing checks above");
  } else if (checkOnly) {
    lines.push("setup --check: ok");
  } else {
    lines.push("setup: complete (re-run is a no-op)");
  }
  return lines.join("\n");
};

const printReport = (
  report: SetupReport,
  options: { check: boolean; json: boolean }
) =>
  Console.log(
    options.json
      ? JSON.stringify(report, null, 2)
      : describeReport(report, options.check)
  );

const main = Effect.fn("setup")(
  function* (argv: string[]) {
    const parsed = yield* parseSetupArgs(argv).pipe(Effect.result);
    if (parsed._tag === "Failure") {
      if (parsed.failure.message === "help") {
        yield* Console.log(SETUP_USAGE);
        return 0;
      }
      return yield* Effect.fail(parsed.failure);
    }
    const options = parsed.success;
    if (!isSupportedTarget(options.target)) {
      yield* printReport(
        reportWith({
          target: options.target,
          mode: options.check ? "check" : "run",
          checks: [
            {
              id: "setup-target",
              ok: false,
              severity: "error",
              detail: `Unknown --target "${options.target}"`,
              remediation: [SETUP_USAGE],
            },
          ],
        }),
        options
      );
      return 1;
    }
    const report = yield* runSetup(options.target, options.check, ROOT);
    yield* printReport(report, options);
    return report.ok ? 0 : 1;
  },
  (program, argv) =>
    program.pipe(
      Effect.catch((error) => {
        const detail = error.message;
        if (!argv.includes("--json")) {
          return Console.error(`setup failed: ${detail}`).pipe(Effect.as(1));
        }
        return printReport(
          reportWith({
            mode: argv.includes("--check") ? "check" : "run",
            checks: [
              {
                id: "setup-failed",
                ok: false,
                severity: "error",
                detail,
                remediation: ["Re-run with --json for the full report"],
              },
            ],
          }),
          { check: argv.includes("--check"), json: true }
        ).pipe(Effect.as(1));
      })
    )
);

if (import.meta.main) {
  runScript(main(process.argv));
}
