import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  buildDevCommand,
  DEV_TARGETS,
  describeStatus,
  devMainCommand,
  localStackCommand,
  needsStack,
  parseDevArgs,
  planDevLaunch,
  statusReport,
  usesWebStack,
} from "./dev.ts";
import { mainWorktreePorts, slotPorts } from "./worktree-env.ts";

const ROOT = join(import.meta.dir, "../..");

describe("parseDevArgs", () => {
  test("defaults to web", () => {
    expect(parseDevArgs([])).toEqual({
      action: "run",
      all: false,
      detach: false,
      headless: false,
      json: false,
      target: "web",
      wait: false,
    });
  });

  test("parses --json and --wait for --status only", () => {
    expect(parseDevArgs(["--status", "--json", "--wait"])).toMatchObject({
      action: "status",
      json: true,
      wait: true,
    });
    expect(() => parseDevArgs(["--json"])).toThrow("--status");
    expect(() => parseDevArgs(["--detach", "--wait"])).toThrow("--status");
  });

  test("explains the flags the shared deployment and Convex needed", () => {
    expect(() => parseDevArgs(["--local"])).toThrow("drop --local");
    expect(() => parseDevArgs(["--push"])).toThrow("drop --push");
    expect(() => parseDevArgs(["--detach", "--teak-api"])).toThrow(
      "drop --teak-api"
    );
    expect(() => parseDevArgs(["convex"])).toThrow("Unknown dev target");
  });

  test("parses --detach, --status and --stop for the web stack", () => {
    expect(parseDevArgs(["--status"]).action).toBe("status");
    expect(parseDevArgs(["--stop"]).action).toBe("stop");
    expect(parseDevArgs(["--detach"]).detach).toBe(true);
    expect(() => parseDevArgs(["extension", "--detach"])).toThrow("web stack");
    expect(() => parseDevArgs(["--all", "--detach"])).toThrow("web stack");
  });

  test("only the web target runs the local stack", () => {
    expect(usesWebStack(parseDevArgs([]))).toBe(true);
    expect(usesWebStack(parseDevArgs(["web"]))).toBe(true);
    expect(usesWebStack(parseDevArgs(["--all"]))).toBe(false);
    expect(usesWebStack(parseDevArgs(["extension"]))).toBe(false);
  });

  test("surfaces other than the core Worker need the stack running", () => {
    expect(needsStack(parseDevArgs(["extension"]))).toBe(true);
    expect(needsStack(parseDevArgs(["--all"]))).toBe(true);
    expect(needsStack(parseDevArgs(["core"]))).toBe(false);
    expect(needsStack(parseDevArgs([]))).toBe(false);
  });

  test("parses --headless and matrix aliases", () => {
    expect(parseDevArgs(["web", "--headless"]).headless).toBe(true);
    expect(parseDevArgs(["core-worker"]).target).toBe("core");
  });

  test("parses a single target", () => {
    expect(parseDevArgs(["extension"]).target).toBe("extension");
  });

  test("parses --all and --check", () => {
    expect(parseDevArgs(["--all"]).all).toBe(true);
    expect(parseDevArgs(["--check", "web"]).action).toBe("check");
  });

  test("rejects unknown targets", () => {
    expect(() => parseDevArgs(["unknown-surface"])).toThrow();
  });

  test("rejects unknown flags", () => {
    expect(() => parseDevArgs(["--typo", "extension"])).toThrow();
  });

  test("rejects multiple targets", () => {
    expect(() => parseDevArgs(["docs", "extension"])).toThrow();
  });
});

describe("buildDevCommand", () => {
  test("a surface maps to its own filter", () => {
    expect(buildDevCommand("extension")).toEqual([
      "turbo",
      "watch",
      "dev",
      "--ui=tui",
      "--filter",
      "@teak/extension",
    ]);
  });

  test("--all starts every surface but the stack's own web app", () => {
    const command = buildDevCommand("web", { all: true });
    expect(command.slice(0, 4)).toEqual(["turbo", "watch", "dev", "--ui=tui"]);
    expect(command).toContain("@teak/docs");
    expect(command).not.toContain("@teak/web");
    expect(command).not.toContain("@teak/convex");
  });

  test("headless streams task output as it arrives", () => {
    expect(buildDevCommand("docs", { headless: true })).toEqual([
      "turbo",
      "watch",
      "dev",
      "--ui=stream",
      "--log-order=stream",
      "--filter",
      "@teak/docs",
    ]);
  });

  test("files targets use workspace filter", () => {
    expect(buildDevCommand("core")).toEqual([
      "bun",
      "run",
      "--filter",
      "@teak/core-worker",
      "dev",
    ]);
  });

  test("every documented target has filters", () => {
    for (const target of Object.keys(DEV_TARGETS)) {
      expect(buildDevCommand(target)[0]).toBe("turbo");
    }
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

  test("files targets use scripts the worker defines", () => {
    const manifest = manifestFor("@teak/core-worker");
    const pkg = JSON.parse(readFileSync(manifest, "utf-8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.dev).toBeDefined();
    expect(pkg.scripts?.["dev:local"]).toBeDefined();
  });
});

describe("describeStatus", () => {
  const state = {
    groups: [41],
    mode: "dev" as const,
    ready: true,
    logPath: "/tmp/stack.log",
    pid: 42,
    ports: mainWorktreePorts(),
    startedAt: "2026-12-06T00:00:00.000Z",
    urls: {
      apiOrigin: "http://127.0.0.1:3024",
      appOrigin: "http://localhost:3000",
      emulatorOrigin: "http://localhost:3020",
    },
  };

  test("tells an agent how to start a stopped stack", () => {
    const text = describeStatus(slotPorts(2), null);
    expect(text).toContain("wt-2");
    expect(text).toContain("bun run dev --detach");
    expect(text).toContain("web 4200");
    expect(text).toContain("local teak-api");
    expect(text).not.toContain("Convex");
  });

  test("points at a running dev stack and its sign-in", () => {
    const text = describeStatus(mainWorktreePorts(), {
      ...state,
      account: { email: "dev+local-main@example.org", password: "pw-123" },
      notes: [
        "Sign in as dev+local-main@example.org / pw-123 (WorkOS emulator); its vault is seeded with 12 sample cards.",
      ],
    });
    expect(text).toContain("Running at http://localhost:3000 (pid 42)");
    expect(text).toContain("bun run dev --stop");
    expect(text).toContain("dev+local-main@example.org");
  });

  test("tells a dev stack apart from an E2E run", () => {
    expect(
      describeStatus(mainWorktreePorts(), { ...state, mode: "e2e" })
    ).toContain("An E2E run is using this checkout's ports");
    expect(
      describeStatus(mainWorktreePorts(), { ...state, ready: false })
    ).toContain("Starting at http://localhost:3000 (pid 42)");
  });
});

describe("planDevLaunch", () => {
  test.each([
    { argv: ["--help"], hasNodeModules: false, launch: { kind: "help" } },
    { argv: ["--status"], hasNodeModules: false, launch: { kind: "status" } },
    { argv: ["--stop"], hasNodeModules: false, launch: { kind: "stop" } },
    { argv: ["--check"], hasNodeModules: false, launch: { kind: "check" } },
    {
      argv: [],
      hasNodeModules: true,
      launch: { detach: false, install: false, kind: "stack" },
    },
    {
      argv: ["--detach"],
      hasNodeModules: false,
      launch: { detach: true, install: true, kind: "stack" },
    },
    {
      argv: ["extension"],
      hasNodeModules: false,
      launch: { install: true, kind: "surfaces" },
    },
    {
      argv: ["--all", "--headless"],
      hasNodeModules: true,
      launch: { install: false, kind: "surfaces" },
    },
  ])(
    "$argv with node_modules=$hasNodeModules",
    ({ argv, hasNodeModules, launch }) => {
      expect(planDevLaunch(parseDevArgs([...argv]), hasNodeModules)).toEqual(
        launch as ReturnType<typeof planDevLaunch>
      );
    }
  );

  test("hands the same arguments to dev-main without loading .env files", () => {
    const command = devMainCommand(["extension", "--headless"]);
    expect(command[0]).toBe(process.execPath);
    expect(command.slice(1)).toEqual([
      "--no-env-file",
      join(ROOT, "scripts/dev/dev-main.ts"),
      "extension",
      "--headless",
    ]);
  });
});

test("runs the local stack in dev mode, without .env files", () => {
  expect(localStackCommand()).toEqual([
    process.execPath,
    "--no-env-file",
    join(ROOT, "scripts/dev/local-stack/run.ts"),
    "--dev",
  ]);
  expect(existsSync(join(ROOT, "scripts/dev/local-stack/run.ts"))).toBe(true);
});

describe("dev.ts before install", () => {
  const packageImports = (entry: string): string[] => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const found = new Set<string>();
    const visit = (file: string) => {
      // JSON data (scripts/deployments.json) imports nothing.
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
    expect(packageImports(join(ROOT, "scripts/dev/dev.ts"))).toEqual([]);
  });

  test("the local stack loads the installed packages that run the app", () => {
    expect(
      packageImports(join(ROOT, "scripts/dev/local-stack/run.ts")).some(
        (entry) => entry.startsWith("@workos/emulate ")
      )
    ).toBe(true);
  });

  test("--help works on its own", () => {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        join(ROOT, "scripts/dev/dev.ts"),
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
      apiOrigin: `http://127.0.0.1:${ports.teakApi}`,
      appOrigin: `http://localhost:${ports.web}`,
      emulatorOrigin: `http://localhost:${ports.emulator}`,
    },
  };

  test("reports a ready stack with its recorded URLs and ports", () => {
    expect(statusReport(ports, { phase: "ready", state: recorded })).toEqual({
      checkout: ports.namespace,
      phase: "ready",
      ports,
      stack: recorded,
    });
  });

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
