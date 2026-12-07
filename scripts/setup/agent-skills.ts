#!/usr/bin/env bun
// Installs the upstream agent skills pinned in skills-lock.json into
// .agents/skills (gitignored). Teak's own skills are committed there beside
// them. `bun run setup`, .agents/setup and the SessionStart hook run it; it
// skips the network once the installed set matches the lock.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "../dev/proc.ts";

const ROOT = join(import.meta.dir, "../..");

export const SKILLS_CLI = "skills@1.10.1";
const STAMP = ".agents/.state/skills-lock.sha256";

export interface AgentSkillsResult {
  detail: string;
  ok: boolean;
}

export const lockedSkillNames = (root: string): string[] => {
  const lock = JSON.parse(
    readFileSync(join(root, "skills-lock.json"), "utf-8")
  ) as { skills: Record<string, unknown> };
  return Object.keys(lock.skills).sort();
};

const lockHash = (root: string): string =>
  createHash("sha256")
    .update(readFileSync(join(root, "skills-lock.json")))
    .digest("hex");

export const agentSkillsAreCurrent = (root: string): boolean => {
  const stamp = join(root, STAMP);
  return (
    existsSync(stamp) &&
    readFileSync(stamp, "utf-8").trim() === lockHash(root) &&
    lockedSkillNames(root).every((name) =>
      existsSync(join(root, ".agents/skills", name, "SKILL.md"))
    )
  );
};

export const installAgentSkills = async (
  root: string = ROOT,
  checkOnly = false
): Promise<AgentSkillsResult> => {
  const count = lockedSkillNames(root).length;
  if (agentSkillsAreCurrent(root)) {
    return {
      ok: true,
      detail: `${count} pinned skills match skills-lock.json`,
    };
  }
  if (checkOnly) {
    return {
      ok: true,
      detail: `pinned skills are missing or stale (would run npx ${SKILLS_CLI} install)`,
    };
  }
  const install = await runCommand(
    [
      "npx",
      "-y",
      SKILLS_CLI,
      "install",
      "--frozen-lockfile",
      "--agent",
      "codex",
    ],
    {
      cwd: root,
      env: { ...process.env, DISABLE_TELEMETRY: "1" },
      timeoutMs: 300_000,
    }
  );
  if (install.exitCode !== 0) {
    const output = `${install.stdout}\n${install.stderr}`.trim().split("\n");
    return {
      ok: false,
      detail: `npx ${SKILLS_CLI} install failed: ${output.at(-1) || "unknown error"}`,
    };
  }
  mkdirSync(join(root, ".agents/.state"), { recursive: true });
  writeFileSync(join(root, STAMP), lockHash(root));
  return { ok: true, detail: `installed ${count} pinned skills` };
};

if (import.meta.main) {
  const result = await installAgentSkills(
    ROOT,
    process.argv.includes("--check")
  );
  console.log(`${result.ok ? "✓" : "✗"} agent-skills: ${result.detail}`);
  process.exitCode = result.ok ? 0 : 1;
}
