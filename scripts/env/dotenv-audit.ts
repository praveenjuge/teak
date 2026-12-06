#!/usr/bin/env bun
import { join } from "node:path";
import {
  ENV_VAR_NAMES,
  getEnvSpec,
  isDeletedAlias,
  isPlatformVar,
} from "./env-contract.ts";
import { readDotenvFile } from "./env-loader.ts";
import { SUPPORTED_DOTENV_FILES } from "./env-targets.ts";

export const DOTENV_AUDIT_VERSION = 1;

const ROOT = join(import.meta.dir, "../..");

export type DotenvFindingKind = "deleted-alias" | "wrong-scope" | "stale-key";

export interface DotenvFinding {
  detail: string;
  kind: DotenvFindingKind;
  name: string;
  path: string;
  severity: "error" | "warn";
}

const isReleaseOnly = (name: string): boolean => {
  const spec = getEnvSpec(name);
  return (
    spec !== undefined &&
    spec.targets.length === 1 &&
    spec.targets[0] === "release"
  );
};

const auditSupportedFile = (
  rel: string,
  root: string,
  findings: DotenvFinding[]
): void => {
  const parsed = readDotenvFile(join(root, rel));
  if (!parsed) {
    return;
  }
  for (const name of parsed.names) {
    if (isDeletedAlias(name)) {
      findings.push({
        kind: "deleted-alias",
        name,
        path: rel,
        severity: "error",
        detail: "deleted alias is still present in local dotenv state",
      });
      continue;
    }
    if (isReleaseOnly(name)) {
      findings.push({
        kind: "wrong-scope",
        name,
        path: rel,
        severity: "warn",
        detail: "release-only credential in a local-profile file",
      });
      continue;
    }
    if (!(ENV_VAR_NAMES.has(name) || isPlatformVar(name))) {
      findings.push({
        kind: "stale-key",
        name,
        path: rel,
        severity: "warn",
        detail: "name is not in the environment contract",
      });
    }
  }
};

export const auditDotenv = (root: string = ROOT): DotenvFinding[] => {
  const findings: DotenvFinding[] = [];
  for (const rel of SUPPORTED_DOTENV_FILES) {
    auditSupportedFile(rel, root, findings);
  }
  return findings.sort((a, b) =>
    `${a.path}:${a.name}:${a.kind}`.localeCompare(
      `${b.path}:${b.name}:${b.kind}`
    )
  );
};

export const hasDotenvErrors = (findings: DotenvFinding[]): boolean =>
  findings.some((finding) => finding.severity === "error");

export interface DotenvAuditReport {
  findings: DotenvFinding[];
  ok: boolean;
  version: number;
}

export const buildDotenvReport = (root: string = ROOT): DotenvAuditReport => {
  const findings = auditDotenv(root);
  return {
    version: DOTENV_AUDIT_VERSION,
    ok: !hasDotenvErrors(findings),
    findings,
  };
};

const main = (): void => {
  const report = buildDotenvReport();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.findings.length === 0) {
    console.log("dotenv-audit: ok (no local dotenv findings).");
  } else {
    for (const finding of report.findings) {
      console.log(
        `${finding.severity === "error" ? "✗" : "~"} ${finding.path}: ${finding.kind}:${finding.name} — ${finding.detail}`
      );
    }
    console.log(
      report.ok ? "dotenv-audit: warnings only." : "dotenv-audit: failing."
    );
  }
  process.exitCode = report.ok ? 0 : 1;
};

if (import.meta.main) {
  main();
}
