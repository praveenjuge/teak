import { describe, expect, test } from "bun:test";
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  DEV_SEED_PACKS,
  findSeedPack,
  unknownPackMessage,
} from "../../apps/core-worker/src/backend/devSeed/packs";

const ROOT = join(import.meta.dir, "../..");
const SKILL = join(ROOT, ".agents/skills/verify-teak");
const FEATURES = join(SKILL, "features");

// The GitHub-style anchor Blume and GitHub give a heading; repeats get -1, -2.
const slug = (heading: string): string =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

const anchors = (markdown: string): Set<string> => {
  const seen = new Map<string, number>();
  const result = new Set<string>();
  const body = markdown.replace(/^```[\s\S]*?^```/gm, "");
  for (const match of body.matchAll(/^#{1,6} (.+)$/gm)) {
    const base = slug(match[1] ?? "");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    result.add(count === 0 ? base : `${base}-${count}`);
  }
  return result;
};

const featureFiles = (): string[] =>
  readdirSync(FEATURES)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .sort();

const recipeFiles = (): string[] => [
  join(SKILL, "SKILL.md"),
  ...featureFiles().map((file) => join(FEATURES, file)),
];

// Ports are leased per checkout (scripts/dev/worktree-env.ts), so a recipe
// takes them from `bun run dev --status`. A port the recipe binds itself
// (`--port 8799`) is the exception.
// A recipe may start its own server on a fixed port (`wrangler dev --port
// 8799`) and then open it; every other port comes from the stack's status.
const hardCodedPorts = (markdown: string): string[] => {
  const ownPorts = new Set(
    [...markdown.matchAll(/\bdev\b[^`\n]*?--port[ =](\d+)/g)].map(
      (match) => match[1]
    )
  );
  const urls = [
    ...markdown.matchAll(/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)/g),
  ];
  const flags = [...markdown.matchAll(/--port[ =](\d+)/g)];
  return [...urls, ...flags]
    .filter((match) => !ownPorts.has(match[1]))
    .map((match) => match[0]);
};

const seedPacks = (markdown: string): string[] => [
  ...new Set(
    [
      ...markdown.matchAll(/\b[Ss]eed(?:s|ed)? `([a-z0-9-]+)`/g),
      ...markdown.matchAll(/"scenario":\s*"([a-z0-9-]+)"/g),
    ].map((match) => match[1] ?? "")
  ),
];

// Repository paths in backticks. Ones with a placeholder (`<run-id>`) or a
// glob are patterns, and runtime files (.agents/.state, dotenv files,
// local.properties) exist only on a machine that ran the stack.
const repoPaths = (markdown: string): string[] =>
  [
    ...markdown.matchAll(
      /`((?:apps|packages|scripts|plugins|\.agents|\.github)\/[^`\s]+)`/g
    ),
  ]
    .map((match) => (match[1] ?? "").replace(/:\d+(?:-\d+)?$/, ""))
    .filter(
      (path) =>
        !(
          /[<>*…{]/.test(path) ||
          path.startsWith(".agents/.state/") ||
          /(?:^|\/)(?:dist|build|\.next|\.output)(?:\/|$)/.test(path) ||
          /(?:^|\/)\.env|local\.properties$/.test(path)
        )
    );

const anchoredLinks = (markdown: string): [string, string][] =>
  [...markdown.matchAll(/\]\(([^)#\s]*)#([^)\s]+)\)/g)]
    .filter((match) => !/^[a-z]+:/.test(match[1] ?? ""))
    .map((match) => [decodeURI(match[1] ?? ""), match[2] ?? ""]);

const relativeLinks = (markdown: string): string[] =>
  [...markdown.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
    .map((match) => decodeURI(match[1] ?? ""))
    .filter((target) => !/^[a-z]+:/.test(target));

describe("verify-teak feature map", () => {
  test("the skill registers with a name and description", () => {
    const skill = readFileSync(join(SKILL, "SKILL.md"), "utf-8");
    expect(skill).toMatch(/^---\nname: verify-teak\ndescription: .+\n---\n/);
  });

  test("every feature file is listed in the index, and every index link resolves", () => {
    const index = readFileSync(join(FEATURES, "README.md"), "utf-8");
    const linked = relativeLinks(index).map((target) =>
      target.replace(/^\.\//, "")
    );
    expect(featureFiles().length).toBeGreaterThan(0);
    for (const file of featureFiles()) {
      expect(linked, `${file} is missing from features/README.md`).toContain(
        file
      );
    }
    for (const target of linked) {
      expect(
        existsSync(join(FEATURES, target)),
        `features/README.md links to missing ${target}`
      ).toBe(true);
    }
  });

  test("the index names each feature by its title", () => {
    // `- [Title](./file.md) covers …`: the title is the feature file's H1.
    const index = readFileSync(join(FEATURES, "README.md"), "utf-8");
    const entries = [
      ...index.matchAll(/^- \[([^\]]+)\]\(\.\/([^)]+\.md)\) covers \S/gm),
    ].map((match) => [match[2] ?? "", match[1] ?? ""] as const);
    expect(entries.map(([file]) => file).sort()).toEqual(featureFiles());
    for (const [file, title] of entries) {
      const heading = readFileSync(join(FEATURES, file), "utf-8").match(
        /^# (.+)$/m
      )?.[1];
      expect(title, `${file}'s index entry`).toBe(heading ?? "");
    }
  });

  test.each(featureFiles())(
    "%s has a title, entry points and feature IDs",
    (file) => {
      const text = readFileSync(join(FEATURES, file), "utf-8");
      expect(text, `${file} must start with an H1`).toMatch(/^# \S/);
      const firstH2 = text.indexOf("\n## ");
      const features =
        firstH2 === -1 ? [text] : text.slice(firstH2).split(/^## /m).slice(1);
      for (const feature of features) {
        const name = feature.split("\n")[0];
        expect(feature, `${file} › ${name} needs an entry point`).toContain(
          "**Reach it:**"
        );
        expect(feature, `${file} › ${name} needs feature ID bullets`).toMatch(
          /^- `[a-z0-9-]+`/m
        );
        expect(
          feature,
          `${file} › ${name} uses the old per-section layout`
        ).not.toMatch(/^### /m);
      }
    }
  );

  test("anchored links from the skill and its features name a real heading", () => {
    for (const file of recipeFiles()) {
      const text = readFileSync(file, "utf-8");
      for (const [target, anchor] of anchoredLinks(text)) {
        const page = target ? join(dirname(file), target) : file;
        if (!existsSync(page)) {
          continue;
        }
        expect(
          anchors(readFileSync(page, "utf-8")).has(anchor),
          `${file} links to ${target}#${anchor}, which has no such heading`
        ).toBe(true);
      }
    }
  });

  test("features point at the public docs instead of describing them again", () => {
    const docsLinks = featureFiles().flatMap((file) =>
      relativeLinks(readFileSync(join(FEATURES, file), "utf-8")).filter(
        (target) => target.includes("apps/docs/content/docs/")
      )
    );
    expect(docsLinks).toContain(
      "../../../../apps/docs/content/docs/features.mdx"
    );
  });

  test("links from the skill and its features resolve", () => {
    const files = [
      join(SKILL, "SKILL.md"),
      ...featureFiles().map((f) => join(FEATURES, f)),
    ];
    for (const file of files) {
      for (const target of relativeLinks(readFileSync(file, "utf-8"))) {
        expect(
          existsSync(join(dirname(file), target)),
          `${file} links to missing ${target}`
        ).toBe(true);
      }
    }
  });

  test("recipes take ports from `bun run dev --status`", () => {
    for (const file of recipeFiles()) {
      expect(
        hardCodedPorts(readFileSync(file, "utf-8")),
        `${file} hard-codes a loopback port`
      ).toEqual([]);
    }
  });

  test("proof commands name runnable specs in their workspace", () => {
    const commands = recipeFiles().flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("**Proved by**"))
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      const match = command.match(
        /^\*\*Proved by\*\* `(bunx e2e run|bun test) (.*?)` from `([^`]+)`/
      );
      expect(match, command).toBeTruthy();
      if (!match) {
        continue;
      }
      const [, runner, specs, workspace] = match;
      const e2e = runner === "bunx e2e run";
      expect(workspace).toBe(e2e ? "packages/tests" : "apps/core-worker");
      for (const spec of specs.split(" ")) {
        expect(spec).toMatch(
          e2e ? /^src\/[\w/-]+\.e2e\.ts$/ : /^src\/[\w/-]+\.test\.ts$/
        );
        expect(existsSync(join(ROOT, workspace, spec)), command).toBe(true);
      }
    }
  });

  test("each advertised local fixture resolves to its own seeder", () => {
    const help = unknownPackMessage();
    for (const pack of DEV_SEED_PACKS) {
      expect(findSeedPack(pack.name)).toBe(pack);
      expect(help).toContain(`${pack.name}: ${pack.description}`);
    }
  });

  test("every seed pack a recipe names exists", () => {
    const known = new Set(DEV_SEED_PACKS.map((pack) => pack.name));
    for (const file of recipeFiles()) {
      for (const pack of seedPacks(readFileSync(file, "utf-8"))) {
        expect(known.has(pack), `${file} seeds unknown pack ${pack}`).toBe(
          true
        );
      }
    }
  });

  test("every repository path a recipe names exists", () => {
    for (const file of recipeFiles()) {
      for (const path of repoPaths(readFileSync(file, "utf-8"))) {
        expect(
          existsSync(join(ROOT, path)) || existsSync(join(SKILL, path)),
          `${file} names missing ${path}`
        ).toBe(true);
      }
    }
  });

  test("the recipe checks catch what they look for", () => {
    expect([
      ...anchors(
        "# API, CLI and MCP\n## Apple app (iPhone, iPad, Mac)\n## Tags\n## Tags"
      ),
    ]).toEqual([
      "api-cli-and-mcp",
      "apple-app-iphone-ipad-mac",
      "tags",
      "tags-1",
    ]);
    expect(
      anchoredLinks("[a](./x.md#y), [b](#z), [c](https://e.com/#q)")
    ).toEqual([
      ["./x.md", "y"],
      ["", "z"],
    ]);
    expect(hardCodedPorts("open `http://localhost:4100/x`")).toEqual([
      "localhost:4100",
    ]);
    expect(
      hardCodedPorts("`wrangler dev --port 8799`, then `localhost:8799`")
    ).toEqual([]);
    expect(
      hardCodedPorts(
        "`wrangler workflows instances describe x --local --port 4102`"
      )
    ).toEqual(["--port 4102"]);
    expect(
      repoPaths("read `apps/docs/dist` or `apps/docs/package.json`")
    ).toEqual(["apps/docs/package.json"]);
    expect(seedPacks("Seed `resave`, then seed `folders-one`.")).toEqual([
      "resave",
      "folders-one",
    ]);
    expect(
      repoPaths(
        "`apps/web/src/x.ts:12`, `.agents/.state/stack.json`, `apps/<x>/y`"
      )
    ).toEqual(["apps/web/src/x.ts"]);
  });

  test.each(["doctor.ts", "api-key.ts"])("helper %s is executable", (name) => {
    expect(() =>
      accessSync(join(SKILL, "scripts", name), constants.X_OK)
    ).not.toThrow();
  });
});
