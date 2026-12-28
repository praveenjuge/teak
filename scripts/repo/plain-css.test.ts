import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// Teak's own screens are styled with named classes in plain CSS: a view says
// `.class("menu-trigger")` and a stylesheet beside it says what that looks
// like. Tailwind stays only where Blume needs it, in apps/docs.

const ROOT = join(import.meta.dir, "../..");

/** Each app's folders already on named classes, as git pathspecs. */
const APPS: Record<string, { hooks: string[]; views: string[] }> = {
  "apps/extension": {
    // Set for tests and scripts to find, with no style of their own.
    hooks: ["vadivam"],
    views: ["apps/extension/entrypoints"],
  },
};

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const tracked = (...paths: string[]): string[] =>
  Bun.spawnSync(
    ["git", "ls-files", "-co", "--exclude-standard", "--", ...paths],
    { cwd: ROOT }
  )
    .stdout.toString()
    .split("\n")
    .filter((path) => path && Bun.file(join(ROOT, path)).size > 0);

const VARIANT = /(?:[a-z@*][\w-]*(?:\[[^\]\s]*\])?(?:\/[\w-]+)?|\[[^\]\s]+\]):/;
const VALUE =
  /(?:\d[\d./]*|px|auto|full|none|screen|min|max|fit|xs|sm|md|lg|[2-9]?xl|start|end|center|between|(?:muted|primary|accent|destructive|card|popover|secondary)(?:-foreground)?|foreground|background|border|input|(?:amber|emerald|red|blue|gray|zinc)-\d+|\[[^\]\s]+\])/;
/** What a Tailwind utility looks like: `hover:bg-accent`, `px-2.5`, `w-[9rem]`. */
const UTILITY = new RegExp(
  `^(?:(?:${VARIANT.source})+!?-?[a-z[][^\\s]*|-?(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy]|size|(?:min-|max-)?[wh]|inset(?:-[xy])?|top|left|right|bottom|z|bg|text|border(?:-[xytrbl])?|rounded(?:-[trbl]{1,2})?|ring|shadow|opacity|items|justify|self|leading|tracking|font|duration|grid-cols|col-span|line-clamp)-${VALUE.source}(?:/[\\w.[\\]]+)?)$`
);

interface ViewStrings {
  /** Class names passed to `.class(...)`. */
  classes: string[];
  /** Every other word in the file's strings that reads as a utility. */
  utilities: string[];
}

const words = (text: string) => text.split(/\s+/).filter(Boolean);

const stringsOf = (path: string, source: string): ViewStrings => {
  const found: ViewStrings = { classes: [], utilities: [] };
  const visit = (node: ts.Node, inClass: boolean) => {
    if (ts.isBinaryExpression(node)) {
      // In `size === "lg" && "wide"`, only "wide" is a class.
      const compares = /^[!=]==?$/.test(node.operatorToken.getText());
      visit(node.left, inClass && !compares);
      visit(node.right, inClass && !compares);
      return;
    }
    // A string with a brace is a stylesheet of its own.
    if (ts.isStringLiteralLike(node) && !node.text.includes("{")) {
      if (inClass) {
        found.classes.push(...words(node.text));
      }
      found.utilities.push(
        ...words(node.text).filter((word) => UTILITY.test(word))
      );
    }
    if (ts.isCallExpression(node)) {
      const { expression } = node;
      const sets =
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "class";
      visit(expression, false);
      for (const argument of node.arguments) {
        visit(argument, sets);
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, inClass));
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true), false);
  return found;
};

describe("reading a view", () => {
  test("tells named classes from Tailwind's", () => {
    expect(
      stringsOf(
        "a.ts",
        `h.div.class("card", tone === "error" && "card-error").attr("role", "x");
         const TONE = "hover:bg-accent px-2.5 [&>svg]:size-4 w-[9rem] text-muted-foreground/50 menu-item";`
      )
    ).toEqual({
      classes: ["card", "card-error"],
      utilities: [
        "hover:bg-accent",
        "px-2.5",
        "[&>svg]:size-4",
        "w-[9rem]",
        "text-muted-foreground/50",
      ],
    });
  });
});

for (const [app, { hooks, views }] of Object.entries(APPS)) {
  describe(app, () => {
    const files = tracked(...views).filter(
      (path) => /\.tsx?$/.test(path) && !path.includes("__tests__")
    );
    const strings = files.map(
      (path) => [path, stringsOf(path, read(path))] as const
    );

    test("its views use no Tailwind class", () => {
      expect(
        strings.flatMap(([path, { utilities }]) =>
          utilities.map((name) => `${path}: ${name}`)
        )
      ).toEqual([]);
    });

    test("every class it sets is in a stylesheet", () => {
      const styled = new Set([
        ...hooks,
        ...tracked(app)
          .filter((path) => path.endsWith(".css"))
          .flatMap((path) =>
            [...read(path).matchAll(/\.([a-z][\w-]*)/gi)].map(
              ([, name]) => name
            )
          ),
      ]);
      expect(
        strings.flatMap(([path, { classes }]) =>
          classes
            .filter((name) => !styled.has(name))
            .map((name) => `${path}: ${name}`)
        )
      ).toEqual([]);
    });
  });
}

test("the browser extension doesn't depend on Tailwind", () => {
  expect(read("apps/extension/package.json")).not.toContain("tailwind");
});
