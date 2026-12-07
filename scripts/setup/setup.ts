#!/usr/bin/env bun
import { join } from "node:path";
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
import { installAgentSkills } from "./agent-skills.ts";

const ROOT = join(import.meta.dir, "../..");

export const requiredBunVersion = (packageManager: string): string => {
  const match = /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager.trim());
  if (!match) {
    throw new Error(
      `Unsupported packageManager "${packageManager}" (expected bun@x.y.z)`
    );
  }
  return match[1];
};

export const checkBunVersion = (
  actual: string,
  required: string
): "ok" | "warn" | "mismatch" => checkRuntimeVersion(actual, required);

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

export const parseSetupArgs = (argv: string[]): SetupOptions => {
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

export const prepareCheckout = async (
  root: string,
  checkOnly: boolean
): Promise<{ checks: SetupCheck[]; ok: boolean }> => {
  const checks: SetupCheck[] = [];
  const failed = (check: SetupCheck) => ({
    checks: [...checks, check],
    ok: false,
  });
  let pinned: { bun: string; node: string };
  try {
    pinned = readPinnedVersions(root);
  } catch (error) {
    return failed({
      id: "setup-runtime-pins",
      ok: false,
      severity: "error",
      detail: error instanceof Error ? error.message : String(error),
      remediation: ["Restore packageManager and engines.node in package.json"],
    });
  }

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
  const nodeActual = await readNodeVersion();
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

  if (!isInstallStale(root)) {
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
  const install = await runCommand(["bun", "ci"], {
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
  try {
    markInstallFresh(root);
  } catch (error) {
    return failed({
      id: "setup-dependencies",
      ok: false,
      severity: "error",
      detail: `bun ci succeeded but the install could not be marked fresh: ${error instanceof Error ? error.message : String(error)}`,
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
};

export const runSetup = async (
  target: SupportedTarget,
  checkOnly: boolean,
  root: string = ROOT
): Promise<SetupReport> => {
  const worktree = await resolveWorktree(root);
  const prepared = await prepareCheckout(root, checkOnly);
  const skills = await installAgentSkills(root, checkOnly);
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
    report.capabilities = await planCapabilities({
      checkNetwork: true,
      root,
      target,
      worktree,
    });
  }
  return report;
};

const printHuman = (report: SetupReport, checkOnly: boolean): void => {
  console.log(
    `\nTeak setup (target: ${report.target}, worktree: ${report.worktree?.namespace ?? "main"})`
  );
  for (const check of report.checks) {
    let mark = "✗";
    if (check.ok) {
      mark = check.severity === "warn" ? "~" : "✓";
    }
    console.log(`  ${mark} ${check.id}: ${check.detail ?? ""}`);
    for (const line of check.remediation ?? []) {
      console.log(`      → ${line}`);
    }
  }
  if (!report.ok) {
    console.log("setup failed: see failing checks above");
  } else if (checkOnly) {
    console.log("setup --check: ok");
  } else {
    console.log("setup: complete (re-run is a no-op)");
  }
};

const main = async (): Promise<void> => {
  let options: SetupOptions;
  try {
    options = parseSetupArgs(process.argv);
  } catch (error) {
    if (error instanceof Error && error.message === "help") {
      console.log(SETUP_USAGE);
      return;
    }
    throw error;
  }
  if (!isSupportedTarget(options.target)) {
    const report = reportWith({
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
    });
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHuman(report, options.check);
    }
    process.exitCode = 1;
    return;
  }
  const report = await runSetup(options.target, options.check, ROOT);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report, options.check);
  }
  process.exitCode = report.ok ? 0 : 1;
};

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (process.argv.includes("--json")) {
      console.log(
        JSON.stringify(
          reportWith({
            mode: process.argv.includes("--check") ? "check" : "run",
            checks: [
              {
                id: "setup-failed",
                ok: false,
                severity: "error",
                detail: error instanceof Error ? error.message : String(error),
                remediation: ["Re-run with --json for the full report"],
              },
            ],
          }),
          null,
          2
        )
      );
    } else {
      console.error(
        `setup failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    process.exitCode = 1;
  }
}
