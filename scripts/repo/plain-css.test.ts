import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

// Teak's own screens are styled with named classes in plain CSS: a view says
// `.class("menu-trigger")` and a stylesheet beside it says what that looks
// like. Tailwind stays only where Blume needs it, in apps/docs.

const ROOT = join(import.meta.dir, "../..");

interface App {
  /** Set for tests, scripts and code to find, with no style of their own. */
  hooks: readonly string[];
  /** The stylesheet every page has, with all it imports. */
  sheet: string;
  views: string;
}

const APPS: Record<string, App> = {
  "apps/extension": {
    hooks: ["vadivam"],
    sheet: "apps/extension/style.css",
    views: "apps/extension/entrypoints",
  },
  "apps/web": {
    hooks: [
      "vadivam",
      // GitHub's names in Markdown, which notes copied out keep.
      "contains-task-list",
      "data-footnote-backref",
      "footnotes",
      // On <html> beside `dark`, which is the one with a style.
      "light",
      "task-list-item",
    ],
    sheet: "apps/web/src/styles/globals.css",
    views: "apps/web/src",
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

const VARIANT =
  /(?:hover|focus|focus-within|focus-visible|active|disabled|dark|before|after|placeholder|file|selection|first|last|odd|even|empty|print|sm|md|lg|xl|2xl|(?:group|peer|data|aria|has|not|in|max|min|motion|pointer|supports|nth)-[^\s:]+|@[^\s:]+|\[[&@][^\s]*\]):/;
const VALUE =
  /(?:\d[\d./]*|px|auto|full|none|screen|min|max|fit|xs|sm|md|lg|[2-9]?xl|start|end|center|between|(?:muted|primary|accent|destructive|card|popover|secondary)(?:-foreground)?|foreground|background|border|input|(?:amber|emerald|red|blue|gray|zinc)-\d+|\[[^\]\s]+\])/;
/** What a Tailwind utility looks like: `hover:bg-accent`, `px-2.5`, `w-[9rem]`. */
const UTILITY = new RegExp(
  `^(?:(?:${VARIANT.source})+!?-?[a-z[][^\\s]*|-?(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy]|size|(?:min-|max-)?[wh]|inset(?:-[xy])?|top|left|right|bottom|z|bg|text|border(?:-[xytrbl])?|rounded(?:-[trbl]{1,2})?|ring|shadow|opacity|items|justify|self|leading|tracking|font|duration|grid-cols|col-span|line-clamp)-${VALUE.source}(?:/[\\w.[\\]]+)?)$`
);

interface ViewStrings {
  /** Class names passed to `.class(...)` and `.classList`'s methods. */
  classes: string[];
  /** The CSS a file carries in its strings. */
  css: string;
  /** Every other word in the file's strings that reads as a utility. */
  utilities: string[];
}

const words = (text: string) => text.split(/\s+/).filter(Boolean);

const stringsOf = (path: string, source: string): ViewStrings => {
  const found: ViewStrings = { classes: [], css: "", utilities: [] };
  const visit = (node: ts.Node, inClass: boolean) => {
    if (ts.isBinaryExpression(node)) {
      // In `size === "lg" && "wide"`, only "wide" is a class.
      const compares = /^[!=]==?$/.test(node.operatorToken.getText());
      visit(node.left, inClass && !compares);
      visit(node.right, inClass && !compares);
      return;
    }
    // A string with a brace is a stylesheet of its own.
    if (ts.isTemplateLiteralToken(node) && node.text.includes("{")) {
      found.css += node.text;
    } else if (ts.isStringLiteralLike(node) && !node.text.includes("{")) {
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
        (expression.name.text === "class" ||
          expression.expression.getText().endsWith(".classList"));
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
         node.classList.remove("card-off");
         const TONE = "hover:bg-accent px-2.5 [&>svg]:size-4 w-[9rem] text-muted-foreground/50 menu-item";`
      )
    ).toEqual({
      classes: ["card", "card-error", "card-off"],
      css: "",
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

/** The stylesheets a file imports: itself and theirs, for a stylesheet. */
const sheetsOf = (path: string, app: string): string[] =>
  [...read(path).matchAll(/@?import "([^"]+\.css)"/g)].flatMap(
    ([, to = ""]) => {
      const sheet = to.startsWith("@/")
        ? join(app, "src", to.slice(2))
        : join(dirname(path), to);
      return [sheet, ...(path.endsWith(".css") ? sheetsOf(sheet, app) : [])];
    }
  );

const classesIn = (css: string): string[] =>
  [...css.matchAll(/\.([a-z][\w-]*)/gi)].map(([, name = ""]) => name);

for (const [app, { hooks, sheet, views }] of Object.entries(APPS)) {
  describe(app, () => {
    const files = tracked(views).filter(
      (path) => /\.tsx?$/.test(path) && !path.includes("__tests__")
    );
    const strings = files.map(
      (path) => [path, stringsOf(path, read(path))] as const
    );

    test("doesn't load Tailwind", () => {
      const css = tracked(app).filter((path) => path.endsWith(".css"));
      expect(read(`${app}/package.json`)).not.toContain("tailwind");
      expect(
        css.filter((path) =>
          /@(?:apply|custom-variant|theme|utility)\b|tailwindcss|--tw-/.test(
            read(path)
          )
        )
      ).toEqual([]);
    });

    test("its views use no Tailwind class", () => {
      expect(
        strings.flatMap(([path, { utilities }]) =>
          utilities.map((name) => `${path}: ${name}`)
        )
      ).toEqual([]);
    });

    test("every class a view sets is in a stylesheet it has", () => {
      const everywhere = new Set([
        ...hooks,
        ...sheetsOf(sheet, app)
          .filter((path) => tracked(path).length > 0)
          .flatMap((path) => classesIn(read(path))),
      ]);
      expect(
        strings.flatMap(([path, { classes, css }]) => {
          const own = new Set(
            [css, ...sheetsOf(path, app).map(read)].flatMap(classesIn)
          );
          return classes
            .filter((name) => !everywhere.has(name) && !own.has(name))
            .map((name) => `${path}: ${name}`);
        })
      ).toEqual([]);
    });
  });
}
