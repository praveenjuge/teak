#!/usr/bin/env bun

/**
 * Environment readiness checks for local development.
 *
 * Validates Bun and Node, dependency lock consistency, the environment
 * contract, local dotenv hygiene, ports, and selected-target readiness.
 * Reports variable names and remediation only, never values.
 *
 * Usage: bun run doctor [--json] [--target <target>]
 *
 * JSON output is `{ version: 1, ok, target, profile, checks }` with stable
 * check IDs. `ok` is false when any error-severity check fails; warnings
 * never fail the report.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkBunVersion,
  checkNodeVersion,
  isInstallStale,
} from "../dev/capabilities.ts";
import {
  isPortInUse,
  resolveWorktree,
  stackPorts,
} from "../dev/worktree-env.ts";
import { auditDotenv } from "../env/dotenv-audit.ts";
import { auditFiles, listScannedFiles } from "../env/env-audit.ts";
import { validateWebEnvContent } from "../env/validate-env.ts";
import { currentStack } from "../lib/stack-state.ts";

const ROOT = join(import.meta.dir, "../..");

export const DOCTOR_VERSION = 1;

export const DOCTOR_TARGETS = [
  "web",
  "core",
  "extension",
  "cli",
  "docs",
] as const;
export type DoctorTarget = (typeof DOCTOR_TARGETS)[number];

export type DoctorSeverity = "error" | "warn";

export interface DoctorCheck {
  detail?: string;
  id: string;
  ok: boolean;
  remediation?: string[];
  severity: DoctorSeverity;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  ok: boolean;
  profile: "local";
  target: DoctorTarget;
  version: number;
}

export interface DoctorOptions {
  json: boolean;
  target: DoctorTarget;
}

export const parseDoctorArgs = (argv: string[]): DoctorOptions => {
  let json = false;
  let target: DoctorTarget = "web";
  const args = argv.slice(2);
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--target") {
      const value = args[++i];
      if (!(DOCTOR_TARGETS as readonly string[]).includes(value ?? "")) {
        throw new Error(
          `Unknown --target "${value ?? ""}" (expected ${DOCTOR_TARGETS.join(", ")})`
        );
      }
      target = value as DoctorTarget;
    } else if (arg === "--help" || arg === "-h") {
      throw new Error("help");
    } else {
      throw new Error(
        `Unknown argument "${arg}" (usage: bun run doctor [--json] [--target <target>])`
      );
    }
    i++;
  }
  return { json, target };
};

export const DOCTOR_USAGE =
  "Usage: bun run doctor [--json] [--target web|core|extension|cli|docs]";

export const findMissingKeys = (content: string, keys: string[]): string[] => {
  const values = new Map<string, string>();
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }
    const [key, ...rest] = trimmed.split("=");
    values.set(key.trim(), rest.join("=").trim());
  }
  return keys.filter((key) => {
    const value = values.get(key);
    if (value === undefined) {
      return true;
    }
    return value.replace(/^['"]|['"]$/g, "").length === 0;
  });
};

export const checkDotenvHygiene = (): DoctorCheck => {
  const findings = auditDotenv(ROOT);
  if (findings.length === 0) {
    return {
      detail: "local dotenv state is clean",
      id: "dotenv-hygiene",
      ok: true,
      severity: "warn",
    };
  }
  const errors = findings.filter((finding) => finding.severity === "error");
  const sample = findings
    .slice(0, 3)
    .map((finding) => `${finding.path}:${finding.name}`)
    .join(", ");
  return {
    detail: `${findings.length} local dotenv finding(s) (${errors.length} error): ${sample}${findings.length > 3 ? ", ..." : ""}`,
    id: "dotenv-hygiene",
    ok: true,
    remediation: [
      "Run bun run scripts/env/dotenv-audit.ts and clean up the named keys",
    ],
    severity: "warn",
  };
};

export const checkDependencyLock = (): DoctorCheck =>
  isInstallStale(ROOT)
    ? {
        detail: "node_modules was not installed from this bun.lock",
        id: "deps-lock",
        ok: false,
        remediation: ["Run bun run setup (it owns installation)"],
        severity: "error",
      }
    : {
        detail: "node_modules was installed from this bun.lock",
        id: "deps-lock",
        ok: true,
        severity: "error",
      };

export const checkEnvAudit = (): DoctorCheck => {
  const files = new Map<string, string>();
  for (const rel of listScannedFiles(ROOT)) {
    files.set(rel, readFileSync(join(ROOT, rel), "utf-8"));
  }
  const findings = auditFiles(files);
  if (findings.length === 0) {
    return {
      detail: "environment contract audit passed",
      id: "env-audit",
      ok: true,
      severity: "error",
    };
  }
  const sample = findings
    .slice(0, 5)
    .map((finding) => `${finding.kind}:${finding.name}`)
    .join(", ");
  return {
    detail: `${findings.length} environment finding(s) (${sample}${findings.length > 5 ? ", ..." : ""})`,
    id: "env-audit",
    ok: false,
    remediation: ["Run bun run scripts/env/env-audit.ts and fix each finding"],
    severity: "error",
  };
};

export const checkPorts = async (): Promise<DoctorCheck> => {
  const worktree = await resolveWorktree(ROOT);
  const scope =
    worktree.namespace === "main"
      ? "main checkout"
      : `worktree ${worktree.namespace}`;
  const { phase, state: running } = currentStack(ROOT);
  if (running && (phase === "ready" || phase === "starting")) {
    return {
      detail: `this checkout's stack is running at ${running.urls.appOrigin} (${scope})`,
      id: "ports",
      ok: true,
      severity: "warn",
    };
  }
  const own = stackPorts(worktree);
  const occupied: number[] = [];
  for (const port of own) {
    if (await isPortInUse(port)) {
      occupied.push(port);
    }
  }
  return occupied.length === 0
    ? {
        detail: `local ports ${own.join(", ")} are free (${scope})`,
        id: "ports",
        ok: true,
        severity: "warn",
      }
    : {
        detail: `ports in use: ${occupied.join(", ")} (${scope})`,
        id: "ports",
        ok: true,
        remediation: [
          "Another process holds this checkout's ports; stop it before bun run dev",
        ],
        severity: "warn",
      };
};

export const checkTargetReadiness = (target: DoctorTarget): DoctorCheck => {
  const id = "target-readiness";
  if (target === "web") {
    const path = join(ROOT, "apps/web/.env.local");
    if (!existsSync(path)) {
      return {
        detail:
          "web needs no local dotenv: bun run dev hands it the local stack's URLs",
        id,
        ok: true,
        severity: "error",
      };
    }
    const issues = validateWebEnvContent(readFileSync(path, "utf-8"));
    if (issues.length > 0) {
      return {
        detail: `apps/web/.env.local is invalid: ${issues.map((issue) => `${issue.key} (${issue.problem})`).join("; ")}`,
        id,
        ok: false,
        remediation: [
          "Fix the listed keys or delete the file; bun run dev needs none",
        ],
        severity: "error",
      };
    }
    return {
      detail: "apps/web/.env.local is valid (bun run dev overrides its URLs)",
      id,
      ok: true,
      severity: "error",
    };
  }
  if (target === "core") {
    if (!existsSync(join(ROOT, "apps/core-worker/wrangler.jsonc"))) {
      return {
        detail: "core worker wrangler.jsonc is missing",
        id,
        ok: false,
        remediation: ["Restore apps/core-worker/wrangler.jsonc"],
        severity: "error",
      };
    }
    return {
      detail:
        "core worker config is present (bun run dev runs it on the local stack)",
      id,
      ok: true,
      severity: "error",
    };
  }
  if (target === "extension") {
    const path = join(ROOT, `apps/${target}/.env.local`);
    return existsSync(path)
      ? {
          detail: `${target} local dotenv is present`,
          id,
          ok: true,
          severity: "error",
        }
      : {
          detail: `${target} .env.local is missing (bun run dev ${target} and shell-provided values still work)`,
          id,
          ok: true,
          remediation: [
            `Set VITE_PUBLIC_API_URL in apps/${target}/.env.local or the shell for a standalone build`,
          ],
          severity: "warn",
        };
  }
  return {
    detail: `${target} needs no local dotenv (defaults and flags apply)`,
    id,
    ok: true,
    severity: "error",
  };
};

export const runDoctor = async (
  target: DoctorTarget
): Promise<DoctorReport> => {
  const checks: DoctorCheck[] = [
    checkBunVersion(),
    await checkNodeVersion(),
    checkDependencyLock(),
    checkEnvAudit(),
    checkDotenvHygiene(),
    checkTargetReadiness(target),
    await checkPorts(),
  ];
  return {
    checks,
    ok: !checks.some((check) => !check.ok && check.severity === "error"),
    profile: "local",
    target,
    version: DOCTOR_VERSION,
  };
};

const printHuman = (report: DoctorReport): void => {
  console.log(
    `\nTeak doctor (target: ${report.target}, profile: ${report.profile})`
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
  console.log(report.ok ? "\ndoctor: ok" : "\ndoctor: failing checks above");
};

const main = async (): Promise<void> => {
  let options: DoctorOptions;
  try {
    options = parseDoctorArgs(process.argv);
  } catch (error) {
    if (error instanceof Error && error.message === "help") {
      console.log(DOCTOR_USAGE);
      return;
    }
    throw error;
  }
  const report = await runDoctor(options.target);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report);
  }
  process.exitCode = report.ok ? 0 : 1;
};

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(
      `doctor failed: ${error instanceof Error ? error.message : String(error)}\n${DOCTOR_USAGE}`
    );
    process.exitCode = 1;
  }
}
