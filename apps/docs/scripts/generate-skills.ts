/**
 * Copies the public skills into `.generated/agent-skills` for Blume's
 * `agents.skills`, which serves them under `/.well-known/agent-skills/`.
 * Blume reads real directories only, so a symlink would be skipped. A skill
 * Blume would skip fails here instead, so it never silently drops out of the
 * discovery index.
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectSkills } from "blume/ai/skills.ts";
import { validatePublicSkill } from "../lib/agentSkills";
import { runScript } from "./run-script";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = join(root, "../../.agents/skills");
const outDir = join(root, ".generated/agent-skills");

export const PUBLIC_SKILLS = ["teak"] as const;

/** Why Blume wouldn't publish each of `names` from `skillsDir`; empty when it would. */
export async function checkPublicSkills(
  skillsDir: string,
  names: readonly string[]
): Promise<string[]> {
  const checks = await Promise.all(
    names.map(async (name) => {
      const dir = join(skillsDir, name);
      try {
        const markdown = await readFile(join(dir, "SKILL.md"), "utf8");
        return validatePublicSkill(name, markdown, await readdir(dir)).errors;
      } catch {
        return [`${name}/SKILL.md is missing.`];
      }
    })
  );
  const errors = checks.flat();
  if (errors.length > 0) {
    return errors;
  }
  const { skills, warnings } = await collectSkills(skillsDir);
  const published = new Set(skills.map((skill) => skill.name));
  return [
    ...warnings,
    ...names
      .filter((name) => !published.has(name))
      .map((name) => `Blume would not publish ${name}.`),
  ];
}

// Turbo runs the docs typecheck and build at once, and both generate. Copy
// into a staging directory and swap it in, so neither run reads or deletes a
// half-copied one; a run that loses the swap keeps the other's copy of the
// same files.
async function generate(): Promise<void> {
  const staging = `${outDir}.tmp-${process.pid}`;
  const discard = () => rm(staging, { force: true, recursive: true });
  await discard();
  await mkdir(staging, { recursive: true });
  for (const skill of PUBLIC_SKILLS) {
    await cp(join(sourceDir, skill), join(staging, skill), { recursive: true });
  }
  const errors = await checkPublicSkills(staging, PUBLIC_SKILLS);
  if (errors.length > 0) {
    await discard();
    throw new Error(
      ["Public skills can't be published:", ...errors].join("\n  ")
    );
  }
  await rm(outDir, { force: true, recursive: true });
  try {
    await rename(staging, outDir);
  } catch (error) {
    await discard();
    if (!existsSync(join(outDir, PUBLIC_SKILLS[0], "SKILL.md"))) {
      throw error;
    }
  }
  console.log(`Copied ${PUBLIC_SKILLS.join(", ")} to ${outDir}`);
}

if (import.meta.main) {
  await runScript(generate);
}
