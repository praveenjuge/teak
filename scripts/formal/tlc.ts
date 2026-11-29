/**
 * Runs every TLA+ model config under packages/<pkg>/formal/<model>/ with
 * the pinned TLC. A config with a `\* expect: <Property>` line replays a
 * known bug, so it passes only when TLC reports that property violated.
 * Every other config passes only when TLC finds no error.
 *
 *   bun run formal                 every config
 *   bun run formal Pre851 Current  configs whose file name contains a word
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const TLC_VERSION = "1.7.4";
const TLC_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLC_VERSION}/tla2tools.jar`;
const TLC_SHA256 =
  "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const JAR = join(ROOT, `node_modules/.cache/tla2tools-${TLC_VERSION}.jar`);

interface ModelConfig {
  cfg: string;
  expect: string | null;
  properties: string[];
  spec: string;
}

type Verdict =
  | { kind: "clean" }
  | { kind: "violated"; property: string }
  | { kind: "error" };

const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const resolveJava = (): string => {
  const java = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, "bin/java")
    : (Bun.which("java") ?? "java");
  if (spawnSync(java, ["-version"]).status !== 0) {
    throw new Error(
      `No working Java at ${java}. Install a JDK (11 or newer) or set JAVA_HOME.`
    );
  }
  return java;
};

const ensureJar = async (): Promise<void> => {
  if (existsSync(JAR) && sha256(readFileSync(JAR)) === TLC_SHA256) {
    return;
  }
  const response = await fetch(TLC_URL);
  if (!response.ok) {
    throw new Error(`Downloading ${TLC_URL} failed: ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (sha256(bytes) !== TLC_SHA256) {
    throw new Error(`${TLC_URL} does not match the pinned sha256.`);
  }
  mkdirSync(dirname(JAR), { recursive: true });
  writeFileSync(`${JAR}.tmp`, bytes);
  renameSync(`${JAR}.tmp`, JAR);
};

const readConfig = (cfg: string): ModelConfig => {
  const text = readFileSync(cfg, "utf-8");
  const dir = dirname(cfg);
  const specs = readdirSync(dir).filter((file) => file.endsWith(".tla"));
  if (specs.length !== 1) {
    throw new Error(`${dir} must hold exactly one .tla module.`);
  }
  const block = text.split(/^PROPERTIES\s*$/m)[1] ?? "";
  return {
    cfg,
    expect: /^\\\* expect: (\w+)$/m.exec(text)?.[1] ?? null,
    properties: block.split(/\s+/).filter((word) => /^\w+$/.test(word)),
    spec: join(dir, specs[0] ?? ""),
  };
};

const verdictOf = (output: string): Verdict => {
  const named = /(?:Invariant|Action property) (\w+) is violated/.exec(output);
  if (named?.[1]) {
    return { kind: "violated", property: named[1] };
  }
  if (output.includes("Temporal properties were violated")) {
    return { kind: "violated", property: "<temporal>" };
  }
  return output.includes("No error has been found")
    ? { kind: "clean" }
    : { kind: "error" };
};

const describe = (verdict: Verdict): string => {
  if (verdict.kind === "violated") {
    return `${verdict.property} violated`;
  }
  return verdict.kind === "clean" ? "no error" : "TLC error";
};

// TLC does not name a violated temporal property, so a temporal expectation
// holds only when the config checks that one property.
const meetsExpectation = (model: ModelConfig, verdict: Verdict): boolean => {
  if (model.expect === null) {
    return verdict.kind === "clean";
  }
  if (verdict.kind !== "violated") {
    return false;
  }
  return verdict.property === "<temporal>"
    ? model.properties.length === 1 && model.properties[0] === model.expect
    : verdict.property === model.expect;
};

const runTlc = (java: string, model: ModelConfig): string => {
  const metadir = mkdtempSync(join(tmpdir(), "teak-tlc-"));
  try {
    const result = spawnSync(
      java,
      [
        "-XX:+UseParallelGC",
        "-cp",
        JAR,
        "tlc2.TLC",
        "-workers",
        "auto",
        "-deadlock",
        "-lncheck",
        "final",
        "-metadir",
        metadir,
        "-config",
        basename(model.cfg),
        basename(model.spec),
      ],
      {
        cwd: dirname(model.cfg),
        encoding: "utf-8",
        maxBuffer: 256 * 1024 * 1024,
      }
    );
    return `${result.stdout}${result.stderr}`;
  } finally {
    rmSync(metadir, { force: true, recursive: true });
  }
};

const main = async (): Promise<number> => {
  const filters = process.argv.slice(2);
  const configs = [...new Bun.Glob("packages/*/formal/*/*.cfg").scanSync(ROOT)]
    .sort()
    .filter(
      (path) =>
        filters.length === 0 ||
        filters.some((word) => basename(path).includes(word))
    );
  if (configs.length === 0) {
    console.error("No model configs matched.");
    return 1;
  }
  const java = resolveJava();
  await ensureJar();
  let failed = 0;
  for (const path of configs) {
    const model = readConfig(join(ROOT, path));
    const started = performance.now();
    const output = runTlc(java, model);
    const verdict = verdictOf(output);
    const seconds = ((performance.now() - started) / 1000).toFixed(0);
    const states =
      [...output.matchAll(/([\d,]+) distinct states found/g)].at(-1)?.[1] ??
      "unknown";
    const wanted = model.expect ? ` (expected ${model.expect} violated)` : "";
    const ok = meetsExpectation(model, verdict);
    console.log(
      `${ok ? "PASS" : "FAIL"} ${path}: ${describe(verdict)}${wanted}, ${states} states, ${seconds}s`
    );
    if (!ok) {
      failed += 1;
      console.log(output.split("\n").slice(-80).join("\n"));
    }
  }
  return failed === 0 ? 0 : 1;
};

if (import.meta.main) {
  try {
    process.exit(await main());
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
