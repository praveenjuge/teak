import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditDotenv,
  buildDotenvReport,
  hasDotenvErrors,
} from "./dotenv-audit.ts";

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

describe("dotenv-audit", () => {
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
    const serialized = JSON.stringify(buildDotenvReport(root));
    expect(serialized).not.toContain(POISON_PASSWORD);
    expect(serialized).toContain("TEAK_TYPO_SECRET");
  });
});
