/**
 * Copies the public skills into `.generated/agent-skills` for Blume's
 * `agents.skills`, which serves them under `/.well-known/agent-skills/`.
 * Blume reads real directories only, so a symlink would be skipped. A skill
 * Blume would skip fails here instead, so it never silently drops out of the
 * discovery index.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runScript, ScriptFailure } from "@teak/scripts/lib/runtime";
import { collectSkills } from "blume/ai/skills.ts";
import { Console, Effect, FileSystem } from "effect";
import { validatePublicSkill } from "../lib/agentSkills";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = join(root, "../../.agents/skills");
const outDir = join(root, ".generated/agent-skills");

export const PUBLIC_SKILLS = ["teak"] as const;

/** Why Blume wouldn't publish each of `names` from `skillsDir`; empty when it would. */
export const checkPublicSkills = Effect.fn("checkPublicSkills")(function* (
  skillsDir: string,
  names: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const errors = (yield* Effect.forEach(names, (name) => {
    const dir = join(skillsDir, name);
    return Effect.all([
      fs.readFileString(join(dir, "SKILL.md")),
      fs.readDirectory(dir),
    ]).pipe(
      Effect.map(
        ([markdown, files]) => validatePublicSkill(name, markdown, files).errors
      ),
      Effect.orElseSucceed(() => [`${name}/SKILL.md is missing.`])
    );
  })).flat();
  if (errors.length > 0) {
    return errors;
  }
  const { skills, warnings } = yield* Effect.promise(() =>
    collectSkills(skillsDir)
  );
  const published = new Set(skills.map((skill) => skill.name));
  return [
    ...warnings,
    ...names
      .filter((name) => !published.has(name))
      .map((name) => `Blume would not publish ${name}.`),
  ];
});

// Turbo runs the docs typecheck and build at once, and both generate. Copy
// into a staging directory and swap it in, so neither run reads or deletes a
// half-copied one; a run that loses the swap keeps the other's copy of the
// same files.
const generate = Effect.fn("generateSkills")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const staging = `${outDir}.tmp-${process.pid}`;
  const discard = fs.remove(staging, { force: true, recursive: true });
  yield* discard;
  yield* fs.makeDirectory(staging, { recursive: true });
  for (const skill of PUBLIC_SKILLS) {
    yield* fs.copy(join(sourceDir, skill), join(staging, skill));
  }
  const errors = yield* checkPublicSkills(staging, PUBLIC_SKILLS);
  if (errors.length > 0) {
    yield* discard;
    return yield* new ScriptFailure({
      message: ["Public skills can't be published:", ...errors].join("\n  "),
    });
  }
  yield* fs.remove(outDir, { force: true, recursive: true });
  yield* fs.rename(staging, outDir).pipe(
    Effect.catch((error) =>
      discard.pipe(
        Effect.andThen(fs.exists(join(outDir, PUBLIC_SKILLS[0], "SKILL.md"))),
        Effect.flatMap((theirs) => (theirs ? Effect.void : Effect.fail(error)))
      )
    )
  );
  yield* Console.log(`Copied ${PUBLIC_SKILLS.join(", ")} to ${outDir}`);
});

if (import.meta.main) {
  runScript(generate());
}
