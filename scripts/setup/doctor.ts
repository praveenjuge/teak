#!/usr/bin/env bun

/**
 * Environment readiness checks for local development.
 *
 * Validates Bun and Node, dependency lock consistency, ports, and
 * selected-target readiness.
 * Reports variable names and remediation only, never values.
 *
 * Usage: bun run doctor [--json] [--target <target>]
 *
 * JSON output is `{ version: 1, ok, target, profile, checks }` with stable
 * check IDs. `ok` is false when any error-severity check fails; warnings
 * never fail the report.
 */

import {
  Console,
  Data,
  Effect,
  FileSystem,
  Option,
  Path,
  Result,
} from "effect";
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
import { validateWebEnvContent } from "../env/validate-env.ts";
import { runScript } from "../lib/runtime.ts";
import { currentStack } from "../lib/stack-state.ts";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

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

/** `--help`, or an argument the doctor doesn't take. */
export class DoctorUsage extends Data.TaggedError("DoctorUsage")<{
  readonly message: string;
}> {}

export const parseDoctorArgs = (
  argv: string[]
): Effect.Effect<DoctorOptions, DoctorUsage> =>
  Effect.fromResult(parseArgv(argv));

const refuse = (message: string) => Result.fail(new DoctorUsage({ message }));

const parseArgv = (
  argv: string[]
): Result.Result<DoctorOptions, DoctorUsage> => {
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
        return refuse(
          `Unknown --target "${value ?? ""}" (expected ${DOCTOR_TARGETS.join(", ")})`
        );
      }
      target = value as DoctorTarget;
    } else if (arg === "--help" || arg === "-h") {
      return refuse("help");
    } else {
      return refuse(
        `Unknown argument "${arg}" (usage: bun run doctor [--json] [--target <target>])`
      );
    }
    i++;
  }
  return Result.succeed({ json, target });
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

export const checkDependencyLock = Effect.map(
  isInstallStale(ROOT),
  (stale): DoctorCheck =>
    stale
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
        }
);

export const checkPorts = Effect.gen(function* () {
  const worktree = yield* resolveWorktree(ROOT);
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
    } satisfies DoctorCheck;
  }
  const own = stackPorts(worktree);
  const occupied: number[] = [];
  for (const port of own) {
    if (yield* isPortInUse(port)) {
      occupied.push(port);
    }
  }
  const check: DoctorCheck =
    occupied.length === 0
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
  return check;
});

export const checkTargetReadiness = Effect.fn("checkTargetReadiness")(
  function* (
    target: DoctorTarget
  ): Effect.fn.Return<DoctorCheck, never, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const exists = (file: string) =>
      fs.exists(path.join(ROOT, file)).pipe(Effect.orElseSucceed(() => false));
    const id = "target-readiness";
    if (target === "web") {
      const content = yield* fs
        .readFileString(path.join(ROOT, "apps/web/.env.local"))
        .pipe(Effect.option);
      if (Option.isNone(content)) {
        return {
          detail:
            "web needs no local dotenv: bun run dev hands it the local stack's URLs",
          id,
          ok: true,
          severity: "error",
        };
      }
      const issues = validateWebEnvContent(content.value);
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
      if (!(yield* exists("apps/core-worker/wrangler.jsonc"))) {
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
      return (yield* exists(`apps/${target}/.env.local`))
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
  }
);

export const runDoctor = Effect.fn("runDoctor")(function* (
  target: DoctorTarget
) {
  const checks: DoctorCheck[] = yield* Effect.all([
    checkBunVersion(),
    checkNodeVersion(),
    checkDependencyLock.pipe(Effect.orElseSucceed(staleCheck)),
    checkTargetReadiness(target),
    checkPorts,
  ]);
  return {
    checks,
    ok: !checks.some((check) => !check.ok && check.severity === "error"),
    profile: "local",
    target,
    version: DOCTOR_VERSION,
  } satisfies DoctorReport;
});

const staleCheck = (): DoctorCheck => ({
  detail: "couldn't read bun.lock or node_modules",
  id: "deps-lock",
  ok: false,
  remediation: ["Run bun run setup (it owns installation)"],
  severity: "error",
});

export const describeReport = (report: DoctorReport): string => {
  const lines = [
    `\nTeak doctor (target: ${report.target}, profile: ${report.profile})`,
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
  lines.push(report.ok ? "\ndoctor: ok" : "\ndoctor: failing checks above");
  return lines.join("\n");
};

const main = Effect.fn("doctor")(
  function* (argv: string[]) {
    const parsed = yield* parseDoctorArgs(argv).pipe(Effect.result);
    if (parsed._tag === "Failure" && parsed.failure.message === "help") {
      yield* Console.log(DOCTOR_USAGE);
      return 0;
    }
    const options = yield* Effect.fromResult(parsed);
    const report = yield* runDoctor(options.target);
    yield* Console.log(
      options.json ? JSON.stringify(report, null, 2) : describeReport(report)
    );
    return report.ok ? 0 : 1;
  },
  Effect.catch((error) =>
    Console.error(`doctor failed: ${error.message}\n${DOCTOR_USAGE}`).pipe(
      Effect.as(1)
    )
  )
);

if (import.meta.main) {
  runScript(main(process.argv));
}
