import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Result } from "effect";
import { DEV_TARGETS, parseDevArgs, statusReport } from "./dev.ts";
import { slotPorts } from "./worktree-env.ts";

const ROOT = join(import.meta.dir, "../..");

describe("parseDevArgs", () => {
  test("parses --json and --wait for --status only", () => {
    expect(
      Result.getOrThrow(parseDevArgs(["--status", "--json", "--wait"]))
    ).toMatchObject({
      action: "status",
      json: true,
      wait: true,
    });
    expect(() => Result.getOrThrow(parseDevArgs(["--json"]))).toThrow(
      "--status"
    );
    expect(() =>
      Result.getOrThrow(parseDevArgs(["--detach", "--wait"]))
    ).toThrow("--status");
  });

  test("rejects unknown targets and flags", () => {
    expect(() => Result.getOrThrow(parseDevArgs(["--local"]))).toThrow(
      "Unknown dev target"
    );
    expect(() => Result.getOrThrow(parseDevArgs(["core"]))).toThrow(
      "Unknown dev target"
    );
  });

  test("parses --detach, --status and --stop for the web stack", () => {
    expect(Result.getOrThrow(parseDevArgs(["--status"])).action).toBe("status");
    expect(Result.getOrThrow(parseDevArgs(["--stop"])).action).toBe("stop");
    expect(Result.getOrThrow(parseDevArgs(["--detach"])).detach).toBe(true);
    expect(() =>
      Result.getOrThrow(parseDevArgs(["extension", "--detach"]))
    ).toThrow("web stack");
    expect(() =>
      Result.getOrThrow(parseDevArgs(["--all", "--detach"]))
    ).toThrow("web stack");
  });

  test("rejects unknown flags", () => {
    expect(() =>
      Result.getOrThrow(parseDevArgs(["--typo", "extension"]))
    ).toThrow();
  });
});

describe("dev target filters", () => {
  const manifests = new Map<string, string>();
  for (const dir of ["apps", "packages"]) {
    for (const entry of readdirSync(join(ROOT, dir), {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const manifest = join(ROOT, dir, entry.name, "package.json");
      if (!existsSync(manifest)) {
        continue;
      }
      const pkg = JSON.parse(readFileSync(manifest, "utf-8")) as {
        name?: string;
      };
      if (pkg.name) {
        manifests.set(pkg.name, manifest);
      }
    }
  }

  const manifestFor = (filter: string): string => {
    if (filter.startsWith(".")) {
      return join(ROOT, filter, "package.json");
    }
    const manifest = manifests.get(filter);
    if (!manifest) {
      throw new Error(`No workspace found for dev filter "${filter}"`);
    }
    return manifest;
  };

  test("every dev target filter has a dev script", () => {
    for (const [target, filters] of Object.entries(DEV_TARGETS)) {
      for (const filter of filters) {
        const manifest = manifestFor(filter);
        expect(existsSync(manifest)).toBe(true);
        const pkg = JSON.parse(readFileSync(manifest, "utf-8")) as {
          scripts?: Record<string, string>;
        };
        expect(
          pkg.scripts?.dev,
          `${target} filter ${filter} must have a dev script`
        ).toBeDefined();
      }
    }
  });
});

describe("launch.ts before install", () => {
  const packageImports = (entry: string): string[] => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const found = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file) || file.endsWith(".json")) {
        return;
      }
      seen.add(file);
      const source = readFileSync(file, "utf-8").replace(/^#!.*\n/, "");
      for (const { path } of transpiler.scanImports(source)) {
        if (path.startsWith(".")) {
          const base = join(dirname(file), path);
          const resolved = [base, `${base}.ts`, `${base}.tsx`].find(
            (candidate) => existsSync(candidate) && candidate.includes(".ts")
          );
          visit(resolved ?? base);
        } else if (!/^(node|bun):|^bun$/.test(path)) {
          found.add(`${path} (from ${file.replace(`${ROOT}/`, "")})`);
        }
      }
    };
    visit(entry);
    return [...found];
  };

  test("imports no installed package, so it can install them first", () => {
    expect(packageImports(join(ROOT, "scripts/lib/launch.ts"))).toEqual([]);
  });

  test("--help works on its own", () => {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        join(ROOT, "scripts/lib/launch.ts"),
        "--no-install",
        "dev/dev.ts",
        "--help",
      ],
      { cwd: ROOT }
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("Usage: bun run dev");
    expect(result.stdout.toString()).toContain("core:local");
  });
});

describe("statusReport", () => {
  const ports = slotPorts(2);
  const recorded = {
    groups: [41],
    mode: "dev" as const,
    ready: true,
    logPath: "/tmp/stack.log",
    pid: 42,
    ports,
    startedAt: "2026-10-25T00:00:00.000Z",
    urls: {
      apiOrigin: `http://localhost:${ports.backendWorker}/api`,
      appOrigin: `http://localhost:${ports.web}`,
      emulatorOrigin: `http://localhost:${ports.emulator}`,
    },
  };

  test("names the account but leaves its password in the state file", () => {
    const sample = "sample-sign-in-word";
    const report = statusReport(ports, {
      phase: "ready",
      state: {
        ...recorded,
        account: { email: "a@b.test", password: sample },
        notes: [`Sign in as a@b.test / ${sample} (WorkOS emulator).`],
      },
    });
    expect(report.stack?.account).toEqual({ email: "a@b.test" });
    expect(JSON.stringify(report)).not.toContain(sample);
    expect(report.stack?.notes).toEqual([
      "Sign in as a@b.test / <in .agents/.state/stack.json> (WorkOS emulator).",
    ]);
  });

  test("leaves out a stack whose owner is gone", () => {
    expect(
      statusReport(ports, { phase: "gone", state: recorded }).stack
    ).toBeNull();
  });
});
