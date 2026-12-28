#!/usr/bin/env bun
// Installs the upstream agent skills pinned in skills-lock.json into
// .agents/skills. `bun run setup`, .agents/setup and the SessionStart hook run it; it
// skips the network once the installed set matches the lock.
import { Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import { Digest } from "effect/crypto";
import { runCommand } from "../dev/proc.ts";
import { runScript } from "../lib/runtime.ts";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

export const SKILLS_CLI = "skills@1.10.1";
const STAMP = ".agents/.state/skills-lock.sha256";
/** Once in the lock; the installer never removes a skill, so setup does. */
const RETIRED_SKILLS = ["shadcn"];

export interface AgentSkillsResult {
  detail: string;
  ok: boolean;
}

const SkillsLock = Schema.fromJsonString(
  Schema.Struct({ skills: Schema.Record(Schema.String, Schema.Unknown) })
);

export const lockedSkillNames = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = yield* fs
    .readFileString(path.join(root, "skills-lock.json"))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(SkillsLock)));
  return Object.keys(lock.skills).sort();
});

const lockHash = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(
    Digest.sha256,
    yield* fs.readFile(path.join(root, "skills-lock.json"))
  );
});

export const agentSkillsAreCurrent = Effect.fnUntraced(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stamp = yield* fs
    .readFileString(path.join(root, STAMP))
    .pipe(Effect.option);
  if (Option.isNone(stamp) || stamp.value.trim() !== (yield* lockHash(root))) {
    return false;
  }
  for (const name of yield* lockedSkillNames(root)) {
    const skill = path.join(root, ".agents/skills", name, "SKILL.md");
    if (!(yield* fs.exists(skill))) {
      return false;
    }
  }
  return true;
});

export const installAgentSkills = Effect.fn("installAgentSkills")(function* (
  root: string = ROOT,
  checkOnly = false
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const count = (yield* lockedSkillNames(root)).length;
  if (yield* agentSkillsAreCurrent(root)) {
    return {
      ok: true,
      detail: `${count} pinned skills match skills-lock.json`,
    } satisfies AgentSkillsResult;
  }
  if (checkOnly) {
    return {
      ok: true,
      detail: `pinned skills are missing or stale (would run npx ${SKILLS_CLI} install)`,
    } satisfies AgentSkillsResult;
  }
  const install = yield* runCommand(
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
    } satisfies AgentSkillsResult;
  }
  for (const name of RETIRED_SKILLS) {
    yield* fs.remove(path.join(root, ".agents/skills", name), {
      force: true,
      recursive: true,
    });
  }
  yield* fs.makeDirectory(path.join(root, ".agents/.state"), {
    recursive: true,
  });
  yield* fs.writeFileString(path.join(root, STAMP), yield* lockHash(root));
  return {
    ok: true,
    detail: `installed ${count} pinned skills`,
  } satisfies AgentSkillsResult;
});

if (import.meta.main) {
  runScript(
    Effect.gen(function* () {
      const result = yield* installAgentSkills(
        ROOT,
        process.argv.includes("--check")
      );
      yield* Console.log(
        `${result.ok ? "✓" : "✗"} agent-skills: ${result.detail}`
      );
      return result.ok ? 0 : 1;
    })
  );
}
