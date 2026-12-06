import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_TEAK_DEV_APP_URL,
  DEFAULT_TEAK_DEV_DOCS_URL,
} from "@teak/shared/devUrls";
import { MAIN_PORTS, MAIN_SITE_URL } from "../dev/worktree-env.ts";

const ROOT = join(import.meta.dir, "../..");

// scripts/deployments.json records the main checkout's local ports. Code that
// can import it derives from it (scripts/dev/worktree-env.ts); the copies
// checked here can't import it.

const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

test("the shared development defaults match the facts file", () => {
  expect(DEFAULT_TEAK_DEV_APP_URL).toBe(MAIN_SITE_URL);
  expect(DEFAULT_TEAK_DEV_DOCS_URL).toBe(`http://localhost:${MAIN_PORTS.docs}`);
});

test("the docs site and extension default to the main checkout's ports", () => {
  // `bun run dev` passes each worktree's ports; these defaults serve a bare
  // `bun run dev` inside the workspace.
  const devScript = (file: string): string =>
    (JSON.parse(read(file)) as { scripts: { dev: string } }).scripts.dev;
  expect(devScript("apps/docs/package.json")).toContain(
    `--port \${DOCS_PORT:-${MAIN_PORTS.docs}}`
  );
  expect(devScript("apps/extension/package.json")).toContain(
    `--port \${EXTENSION_PORT:-${MAIN_PORTS.extension}}`
  );
});

test("the docs state the main checkout's ports", () => {
  const p = MAIN_PORTS;
  expect(
    read("apps/docs/content/docs/(open-source)/development.mdx")
  ).toContain(
    `The main checkout keeps web ${p.web}, docs ${p.docs} and extension ${p.extension}.`
  );
  expect(read("apps/docs/content/docs/(open-source)/testing.mdx")).toContain(
    `The main checkout uses web ${p.web}, the emulator ${p.emulator}/${p.emulatorUpstream} and the Core Worker ${p.coreWorker} (its inspector on ${p.coreWorkerInspector}), and teak-api ${p.teakApi} (its inspector on ${p.teakApiInspector})`
  );
});

test("debug builds default to the main checkout's local stack", () => {
  const p = MAIN_PORTS;
  const edge = `http://localhost:${p.coreWorker}/api`;
  const emulator = `http://localhost:${p.emulator}`;
  const gradle = read("apps/android/app/build.gradle.kts");
  expect(gradle).toContain(`val localStackApiUrl = "${edge}"`);
  expect(gradle).toContain(`val localStackWorkOsUrl = "${emulator}"`);
  expect(gradle).toContain(
    `adb reverse tcp:${p.coreWorker} tcp:${p.coreWorker}`
  );
  expect(gradle).toContain(`adb reverse tcp:${p.emulator} tcp:${p.emulator}`);
  const xcode = read("apps/apple/project.yml");
  expect(xcode).toContain(`TEAK_APP_API_URL: ${edge}`);
  expect(xcode).toContain(`TEAK_WORKOS_URL: ${emulator}`);
  expect(read("apps/raycast/src/lib/constants.ts")).toContain(
    `const DEFAULT_TEAK_DEV_API_URL = "http://127.0.0.1:${p.teakApi}";`
  );
});
