import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Result, Schema } from "effect";
import { Yaml } from "effect/encoding";

const ROOT = join(import.meta.dir, "../..");

/** What Agent Skills tools need from a SKILL.md's frontmatter. */
const Frontmatter = Schema.Struct({
  description: Schema.String,
  name: Schema.String,
});
const isFrontmatter = Schema.is(Frontmatter);

const git = (...args: string[]) =>
  Bun.spawnSync(["git", ...args], { cwd: ROOT, stderr: "ignore" });

const findNestedSkills = (root: string): string[] => {
  const nested: string[] = [];
  for (const area of ["apps", "packages"]) {
    const areaDir = join(root, area);
    if (!existsSync(areaDir)) {
      continue;
    }
    for (const entry of readdirSync(areaDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const skills = join(areaDir, entry.name, ".agents", "skills");
        if (existsSync(skills)) {
          nested.push(`${area}/${entry.name}/.agents/skills`);
        }
      }
    }
  }
  return nested;
};

describe("agent skills", () => {
  test("skills live only in the canonical root source", () => {
    expect(findNestedSkills(ROOT)).toEqual([]);
    expect(existsSync(join(ROOT, ".agents/skills"))).toBe(true);
  });

  // Upstream skills are installed from skills-lock.json, never committed.
  test("every locked skill is pinned, gitignored and untracked", () => {
    const lock = JSON.parse(
      readFileSync(join(ROOT, "skills-lock.json"), "utf-8")
    ) as { skills: Record<string, { commit?: string }> };
    const names = Object.keys(lock.skills);
    expect(names.length).toBeGreaterThan(0);
    const unpinned = names.filter(
      (name) => !/^[0-9a-f]{40}$/.test(lock.skills[name].commit ?? "")
    );
    expect(unpinned).toEqual([]);
    const paths = names.map((name) => `.agents/skills/${name}/SKILL.md`);
    const ignored = git("check-ignore", "--no-index", ...paths)
      .stdout.toString()
      .split("\n")
      .filter(Boolean);
    expect(ignored).toEqual(paths);
    const dirs = names.map((name) => `.agents/skills/${name}`);
    expect(git("ls-files", "--", ...dirs).stdout.toString()).toBe("");
  });

  // Agent Skills tools skip a skill whose frontmatter isn't valid YAML.
  test("every committed skill has YAML frontmatter with a name and description", () => {
    const skillsDir = join(ROOT, ".agents/skills");
    const committed = new Set(
      git("ls-files", ".agents/skills")
        .stdout.toString()
        .split("\n")
        .filter(Boolean)
        .map((file) => file.split("/")[2])
    );
    const broken = [...committed].flatMap((name) => {
      const text = readFileSync(join(skillsDir, name, "SKILL.md"), "utf-8");
      const block = text.match(/^---\n([\s\S]*?)\n---/)?.[1];
      const data =
        block === undefined
          ? undefined
          : Result.getOrUndefined(Yaml.parse(block));
      return isFrontmatter(data) && data.name === name ? [] : [name];
    });
    expect(broken).toEqual([]);
  });
});
