import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  auditDotenv,
  auditFiles,
  extractShellUses,
  extractTurboDecls,
  extractWorkflowEnvKeys,
  extractWorkflowRefs,
  extractWranglerDecls,
  findSecretDiagnostics,
  hasDotenvErrors,
  isTurboConfig,
  listScannedFiles,
} from "./env-audit.ts";

describe("env-audit extractors", () => {
  test("workflow secrets and vars references resolve with lines", () => {
    const { secrets, vars } = extractWorkflowRefs(
      `a: $${"{{ secrets.FOO_BAR }}"}\nb: $${"{{ vars.BAZ_QUX }}"}`
    );
    expect(secrets).toEqual([{ name: "FOO_BAR", line: 1 }]);
    expect(vars).toEqual([{ name: "BAZ_QUX", line: 2 }]);
  });

  test("workflow vars-with-secrets fallbacks resolve both sides", () => {
    const { secrets, vars } = extractWorkflowRefs(
      `a: $${"{{ vars.PUBLIC_URL || secrets.PUBLIC_URL }}"}`
    );
    expect(secrets).toEqual([{ name: "PUBLIC_URL", line: 1 }]);
    expect(vars).toEqual([{ name: "PUBLIC_URL", line: 1 }]);
  });

  test("top-level workflow env blocks survive blanks and comments", () => {
    const keys = extractWorkflowEnvKeys(
      [
        "env:",
        "  FOO: bar",
        "",
        "  # comment",
        "  BAZ_QUX: 1",
        "jobs:",
        "  build:",
        "    env: # trailing comment",
        "      NESTED_ONE: x",
        "",
        "      NESTED_TWO: y",
        "    runs-on: ubuntu-latest",
      ].join("\n")
    );
    expect(keys.map((key) => key.name)).toEqual([
      "FOO",
      "BAZ_QUX",
      "NESTED_ONE",
      "NESTED_TWO",
    ]);
  });

  test("turbo.jsonc declarations are read, comments and all", () => {
    const decls = extractTurboDecls(
      '{\n  // shared\n  "globalEnv": ["A_ONE"],\n  "tasks": { "build": { "env": ["B_TWO",] } },\n}',
      "apps/x/turbo.jsonc"
    );
    expect(decls.map((decl) => decl.name).sort()).toEqual(["A_ONE", "B_TWO"]);
    expect(isTurboConfig("apps/x/turbo.jsonc")).toBe(true);
    expect(isTurboConfig("turbo.json")).toBe(true);
    expect(isTurboConfig("apps/x/not-turbo.json")).toBe(false);
  });

  test("a Turbo config that doesn't parse fails the audit", () => {
    expect(() => extractTurboDecls('{"globalEnv": [', "turbo.json")).toThrow(
      "Could not parse turbo.json"
    );
  });

  test("wrangler declarations include bindings named by name, not other names", () => {
    const config = `{
      "name": "core-worker",
      // A comment
      "r2_buckets": [{ "binding": "BUCKET", "bucket_name": "teak-files" }],
      "ratelimits": [{ "name": "API_LIMITER", "namespace_id": "1001" }],
      "durable_objects": {
        "bindings": [{ "name": "OBJECT_GATES", "class_name": "Gate" }]
      },
      "containers": [{ "class_name": "Gate", "name": "teak-gate" }],
      "workflows": [{ "name": "teak-run", "binding": "RUNS", "class_name": "Run" }],
      "vars": { "MAX_BODY_BYTES": "1" }
    }`;
    expect(extractWranglerDecls(config).sort()).toEqual([
      "API_LIMITER",
      "BUCKET",
      "MAX_BODY_BYTES",
      "OBJECT_GATES",
      "RUNS",
    ]);
  });

  test("shell uses ignore locals, lowercase, and platform names", () => {
    const uses = extractShellUses(
      `BASE_URL="\${SMOKE_BASE_URL:-\${BASE_URL:-x}}"\nIS_PROD=1\nEXPECTED_BASE="\${EXPECTED_BASE_URL:-}"\nEXPECTED_BASE="\${EXPECTED_BASE%/}"\necho "$BASE_URL $IS_PROD $HOME \${slug} $EXPECTED_BASE"`
    );
    expect(uses.map((use) => use.name).sort()).toEqual([
      "BASE_URL",
      "EXPECTED_BASE_URL",
      "SMOKE_BASE_URL",
    ]);
  });

  test("secret diagnostics flag interpolated secrets only", () => {
    const flagged = findSecretDiagnostics(
      "scripts/setup/doctor.ts",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture intentionally contains interpolation syntax
      "console.log(`token ${process.env.WORKOS_API_KEY}`);"
    );
    expect(flagged).toHaveLength(1);
    expect(flagged[0].kind).toBe("secret-in-diagnostics");
    const clean = findSecretDiagnostics(
      "scripts/setup/doctor.ts",
      "const present = Boolean(process.env.WORKOS_API_KEY);\nconsole.log('checked');"
    );
    expect(clean).toHaveLength(0);
  });

  test("secret diagnostics flag aliased secrets", () => {
    const flagged = findSecretDiagnostics(
      "scripts/setup/doctor.ts",
      "const token = process.env.WORKOS_API_KEY;\nconsole.log(token);"
    );
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({
      kind: "secret-in-diagnostics",
      name: "WORKOS_API_KEY",
    });
    const unlogged = findSecretDiagnostics(
      "scripts/setup/doctor.ts",
      "const token = process.env.WORKOS_API_KEY;\nconsole.log('checked');"
    );
    expect(unlogged).toHaveLength(0);
  });

  test("secret diagnostics flag platform credentials and typed reads", () => {
    const platform = findSecretDiagnostics(
      "scripts/setup/doctor.ts",
      "console.log(process.env.GITHUB_TOKEN);"
    );
    expect(platform).toHaveLength(1);
    expect(platform[0].name).toBe("GITHUB_TOKEN");
    const typed = findSecretDiagnostics(
      "scripts/setup/doctor.ts",
      "console.log(env.FILES_SIGNING_SECRET);"
    );
    expect(typed).toHaveLength(1);
    expect(typed[0].name).toBe("FILES_SIGNING_SECRET");
  });
});

describe("env-audit auditFiles", () => {
  test("undeclared reads fail with file and line", () => {
    const findings = auditFiles(
      new Map([["apps/web/src/a.ts", "const x = process.env.MADE_UP_VAR;\n"]])
    );
    expect(
      findings.some(
        (finding) =>
          finding.kind === "undeclared" &&
          finding.name === "MADE_UP_VAR" &&
          finding.path === "apps/web/src/a.ts:1"
      )
    ).toBe(true);
  });

  test("deleted aliases fail even when otherwise valid", () => {
    const findings = auditFiles(
      new Map([
        ["apps/core-worker/src/backend/a.ts", "process.env.PUBLIC_API_URL\n"],
      ])
    );
    expect(
      findings.some(
        (finding) =>
          finding.kind === "deleted-alias" && finding.name === "PUBLIC_API_URL"
      )
    ).toBe(true);
  });

  test("turbo wildcards fail", () => {
    const findings = auditFiles(
      new Map([
        [
          "turbo.json",
          JSON.stringify({ tasks: { build: { env: ["FOO_*"] } } }),
        ],
      ])
    );
    expect(findings.some((finding) => finding.kind === "turbo-wildcard")).toBe(
      true
    );
  });

  test("platform names pass without contract entries", () => {
    const findings = auditFiles(
      new Map([
        [
          "apps/web/src/a.ts",
          "const a = process.env.CI;\nconst b = process.env.WORKERS_CI_COMMIT_SHA;\n",
        ],
      ])
    );
    expect(
      findings.filter((finding) => finding.kind === "undeclared")
    ).toHaveLength(0);
  });

  test("direct alias reads fail outside accessors", () => {
    const findings = auditFiles(
      new Map([
        [
          "apps/web/src/a.ts",
          "const url = process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI;\n",
        ],
      ])
    );
    expect(
      findings.some(
        (finding) =>
          finding.kind === "direct-alias-read" &&
          finding.name === "VITE_PUBLIC_WORKOS_REDIRECT_URI"
      )
    ).toBe(true);
  });

  test("accessors, tests, and the e2e harness may touch aliases", () => {
    const findings = auditFiles(
      new Map([
        [
          "apps/web/src/lib/public-env.ts",
          "const url = process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI;\n",
        ],
        [
          "apps/extension/lib/env.ts",
          "const url = import.meta.env.VITE_PUBLIC_WORKOS_REDIRECT_URI;\n",
        ],
        [
          "apps/web/src/tests/setup.ts",
          "const url = process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI;\n",
        ],
        [
          "packages/tests/src/harness.ts",
          "const url = process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI;\n",
        ],
      ])
    );
    expect(
      findings.filter((finding) => finding.kind === "direct-alias-read")
    ).toHaveLength(0);
  });
});

describe("turbo env scoping", () => {
  const root = join(import.meta.dir, "../..");
  const load = (rel: string) =>
    JSON.parse(readFileSync(join(root, rel), "utf-8")) as {
      globalEnv?: string[];
      tasks?: Record<
        string,
        { env?: string[]; inputs?: string[]; passThroughEnv?: string[] }
      >;
    };

  test("root config carries no env declarations or dotenv inputs", () => {
    const config = load("turbo.json");
    expect(config.globalEnv ?? []).not.toContain("SITE_URL");
    for (const task of Object.values(config.tasks ?? {})) {
      expect(task.env ?? []).toEqual([]);
      expect(
        (task.inputs ?? []).filter((input) => input.includes(".env"))
      ).toEqual([]);
    }
  });
});

describe("env-audit file walk", () => {
  test("scans hooks, setup and native apps, and skips build output and nested checkouts", () => {
    const root = mkdtempSync(join(tmpdir(), "teak-env-audit-"));
    for (const file of [
      ".agents/hooks/session-start.sh",
      ".github/workflows/ci.yml",
      "apps/android/scripts/e2e-session.ts",
      "apps/web/src/a.ts",
      "apps/android/app/build/generated.json",
      "apps/web/dist/server/index.js",
      ".claude/worktrees/other/apps/web/src/a.ts",
      "node_modules/x/index.js",
      ".agents/.state/stack.json",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    expect(listScannedFiles(root)).toEqual([
      ".agents/hooks/session-start.sh",
      ".github/workflows/ci.yml",
      "apps/android/scripts/e2e-session.ts",
      "apps/web/src/a.ts",
    ]);
  });

  test("a directory link that points back up is walked once", () => {
    const root = mkdtempSync(join(tmpdir(), "teak-env-audit-"));
    mkdirSync(join(root, "apps/web/src"), { recursive: true });
    writeFileSync(join(root, "apps/web/src/a.ts"), "");
    symlinkSync(root, join(root, "apps/web/src/loop"));
    expect(listScannedFiles(root)).toEqual(["apps/web/src/a.ts"]);
  });
});

const POISON_PASSWORD = "poison-e2e-password-7a1e";

let roots: string[] = [];
afterEach(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
  roots = [];
});

const makeRoot = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "teak-dotenv-"));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
};

const kinds = (root: string): string[] =>
  auditDotenv(root).map(
    (finding) =>
      `${finding.severity}:${finding.kind}:${finding.path}:${finding.name}`
  );

describe("dotenv audit", () => {
  test("clean tree reports no findings", () => {
    const root = makeRoot({
      "apps/web/.env.local":
        "VITE_PUBLIC_API_URL=http://localhost:4104\nVITE_PUBLIC_WORKOS_REDIRECT_URI=http://localhost:3000/callback\n",
    });
    expect(auditDotenv(root)).toEqual([]);
  });

  test("deleted aliases are errors", () => {
    const root = makeRoot({
      "apps/web/.env.local": "PROD_SITE_URL=https://example.com\n",
    });
    expect(kinds(root)).toContain(
      "error:deleted-alias:apps/web/.env.local:PROD_SITE_URL"
    );
    expect(hasDotenvErrors(auditDotenv(root))).toBe(true);
  });

  test("release-only credentials in local files are wrong-scope", () => {
    const root = makeRoot({
      "apps/extension/.env.local": "CHROME_CLIENT_SECRET=lorem\n",
    });
    expect(kinds(root)).toContain(
      "warn:wrong-scope:apps/extension/.env.local:CHROME_CLIENT_SECRET"
    );
  });

  test("unknown keys are stale-key warnings", () => {
    const root = makeRoot({
      "apps/web/.env.local": "TEAK_TYPO_VARNAME=oops\n",
    });
    expect(kinds(root)).toContain(
      "warn:stale-key:apps/web/.env.local:TEAK_TYPO_VARNAME"
    );
  });

  test("report never contains secret values", () => {
    const root = makeRoot({
      "apps/web/.env.local": `WORKOS_COOKIE_PASSWORD=${POISON_PASSWORD}\nTEAK_TYPO_SECRET=${POISON_PASSWORD}\n`,
      "apps/extension/.env.local": `CHROME_CLIENT_SECRET=${POISON_PASSWORD}\n`,
    });
    const serialized = JSON.stringify(auditDotenv(root));
    expect(serialized).not.toContain(POISON_PASSWORD);
    expect(serialized).toContain("TEAK_TYPO_SECRET");
  });
});
