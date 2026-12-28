import { join } from "node:path";
import { expect, layer } from "@teak/shared/testing/effectTest";
import { Effect, Schema } from "effect";
import { runCommand } from "../dev/proc.ts";
import { ScriptServices } from "../lib/runtime.ts";
import plugin from "./plugin.ts";

const ROOT = join(import.meta.dir, "../..");

/**
 * Code for each rule, linted as if it were in `file`, so bunfig.toml has to
 * switch the rule on there. The rule must report the lines that end with
 * `// bad` and no others.
 */
const SAMPLES: Record<string, { code: string; file: string }[]> = {
  "no-bare-app-reload": [
    {
      file: "packages/tests/src/web/sample.e2e.ts",
      code: `
        yield* page.reload(); // bad
        yield* reloadApp(browser);
        location.reload(true);
      `,
    },
  ],
  "no-e2e-agent": [
    {
      file: "packages/tests/src/web/sample.e2e.ts",
      code: `
        agent.act("open the card"); // bad
        agent.assert("the card is open"); // bad
        page.act("open the card");
        expect(card).toBeVisible();
      `,
    },
  ],
  "no-e2e-guesswork": [
    {
      file: "packages/tests/src/web/sample.e2e.ts",
      code: `
        page.waitForTimeout(500); // bad
        setTimeout(done, 500); // bad
        test.skip("later", () => {}); // bad
        page.goto("/", { waitUntil: "networkidle" }); // bad
        while (waiting) { try { step(); } catch {} } // bad
        for (;;) { step().catch(ignore); } // bad
        do { try { step(); } catch {} } while (waiting); // bad
        setTimeout(done, 0);
        for (const card of cards) { open(card); }
        test("now", () => {});
      `,
    },
  ],
  "no-floating-assertion": [
    {
      file: "packages/shared/sample.test.ts",
      code: `
        expect(save()).resolves.toBe(1); // bad
        expect(save()).rejects.toThrow(); // bad
        expect(save()).resolves.not.toBe(1); // bad
        await expect(save()).resolves.toBe(1);
        expect(1).toBe(1);
      `,
    },
  ],
  "no-promise-code": [
    {
      file: "packages/shared/sample.ts",
      code: `
        const later = async () => 1; // bad
        const methods = { async later() {} }; // bad
        new Promise(() => {}); // bad
        Promise.all([]); // bad
        saved.then(show); // bad
        fetch("/"); // bad
        globalThis.fetch("/"); // bad
        try { step(); } catch {} // bad
        env.ASSETS.fetch(request);
        Effect.try(() => step());
        // eslint-disable-next-line teak/no-promise-code -- A real boundary.
        fetch("/");
      `,
    },
    {
      file: "packages/shared/sample.test.ts",
      code: "const later = async () => 1;",
    },
    { file: "apps/docs/sample.ts", code: "const later = async () => 1;" },
  ],
  "no-remove-child": [
    {
      file: "apps/web/src/sample.ts",
      code: `
        parent.removeChild(node); // bad
        node.remove();
      `,
    },
  ],
  "no-translucent-icon-color": [
    {
      file: "apps/web/src/sample.ts",
      code: `
        h.div.class("[&>svg]:text-primary/55"); // bad
        h.div.class("svg text-primary/55"); // bad
        h.div.class("[&>svg]:text-primary [&>svg]:opacity-55");
        h.p.class("text-primary/55");
      `,
    },
    {
      file: "apps/docs/sample.tsx",
      code: `
        const a = <p className="text-primary/55"><Icon /></p>; // bad
        const b = <p className="text-primary/55">Words</p>;
        const c = <p className="text-primary opacity-55"><Icon /></p>;
      `,
    },
  ],
  "no-ui-string": [
    {
      file: "apps/web/src/sample.ts",
      code: `
        h.p.children("Save this card"); // bad
        h.p.children(busy ? "Saving" : t("save")); // bad
        h.p.children(\`Saved \${count} cards\`); // bad
        h.img.attr("alt", "A saved card"); // bad
        h.button.attrs({ "aria-label": "Close" }); // bad
        toast("Saved"); // bad
        toast.error("Could not save"); // bad
        new Intl.NumberFormat("en-US"); // bad
        h.p.children(t("save"));
        h.p.children("Teak", " · ", "https://teakvault.com", "@name");
        h.p.class("text-primary");
        h.button.attrs({ type: "button", "aria-label": t("close") });
        toast(t("saved"));
      `,
    },
    {
      file: "apps/web/src/components/ui/sample.ts",
      code: 'h.p.children("Save this card");',
    },
  ],
};

const Report = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      messages: Schema.Array(
        Schema.Struct({
          line: Schema.Finite,
          ruleId: Schema.NullOr(Schema.String),
        })
      ),
    })
  )
);

const reportedLines = Effect.fnUntraced(function* (
  rule: string,
  file: string,
  code: string
) {
  const { stderr, stdout } = yield* runCommand(
    [
      process.execPath,
      "lint",
      "--no-script",
      "--format=json",
      "--stdin",
      `--stdin-filename=${file}`,
    ],
    { cwd: ROOT, stdin: code, timeoutMs: 30_000 }
  );
  const report = yield* Schema.decodeEffect(Report)(stdout).pipe(
    Effect.mapError(() => new Error(`bun lint on ${file} said: ${stderr}`))
  );
  const lines = report
    .flatMap(({ messages }) => messages)
    .filter(({ ruleId }) => ruleId === `teak/${rule}`)
    .map(({ line }) => line);
  return [...new Set(lines)].sort((a, b) => a - b);
});

layer(ScriptServices, { excludeTestServices: true })("lint plugin", (it) => {
  it.effect("every rule has a sample that fails", () =>
    Effect.sync(() => {
      const failing = Object.entries(SAMPLES)
        .filter(([, samples]) =>
          samples.some(({ code }) => code.includes("// bad"))
        )
        .map(([rule]) => rule);
      expect(failing.sort()).toEqual(Object.keys(plugin.rules).sort());
    })
  );

  for (const [rule, samples] of Object.entries(SAMPLES)) {
    for (const { code, file } of samples) {
      it.effect(
        `${rule} in ${file}`,
        () =>
          Effect.gen(function* () {
            const bad = code
              .split("\n")
              .flatMap((line, index) =>
                line.endsWith("// bad") ? [index + 1] : []
              );
            expect(yield* reportedLines(rule, file, code)).toEqual(bad);
          }),
        30_000
      );
    }
  }
});
