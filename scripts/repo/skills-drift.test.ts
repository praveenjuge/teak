import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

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

describe("skills drift", () => {
  test("convex skills live only in the canonical root source", () => {
    expect(findNestedSkills(ROOT)).toEqual([]);
    expect(existsSync(join(ROOT, ".agents/skills"))).toBe(true);
  });

  test("every locked skill is installed in the canonical source", () => {
    const lock = JSON.parse(
      readFileSync(join(ROOT, "skills-lock.json"), "utf-8")
    ) as { skills: Record<string, { ref?: string; source?: string }> };
    const names = Object.keys(lock.skills);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(
        existsSync(join(ROOT, ".agents/skills", name, "SKILL.md")),
        `${name} is locked but missing from .agents/skills`
      ).toBe(true);
    }
  });

  // `npx skills` installs each skill's evals and Codex UI metadata too.
  // Agents never read them, so delete them after every install or update.
  test("vendored skills ship without evals or agents folders", () => {
    const skillsDir = join(ROOT, ".agents/skills");
    const extras = readdirSync(skillsDir).flatMap((name) =>
      ["evals", "agents"]
        .filter((folder) => existsSync(join(skillsDir, name, folder)))
        .map((folder) => `.agents/skills/${name}/${folder}`)
    );
    expect(extras).toEqual([]);
  });

  // Agent Skills tools skip a skill whose frontmatter isn't valid YAML.
  test("every skill has YAML frontmatter with a name and description", () => {
    const skillsDir = join(ROOT, ".agents/skills");
    const broken = readdirSync(skillsDir).flatMap((name) => {
      const text = readFileSync(join(skillsDir, name, "SKILL.md"), "utf-8");
      const block = text.match(/^---\n([\s\S]*?)\n---/)?.[1];
      try {
        const data = block === undefined ? undefined : Bun.YAML.parse(block);
        const valid =
          typeof data === "object" &&
          data !== null &&
          "name" in data &&
          data.name === name &&
          "description" in data &&
          typeof data.description === "string";
        return valid ? [] : [name];
      } catch {
        return [name];
      }
    });
    expect(broken).toEqual([]);
  });
});
