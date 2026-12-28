import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { runPage } from "../effect/page";
import { type Browser, expect, test } from "../helpers/test";
import { type EditorCase, editorCases, type Step } from "./cases";
import * as inPage from "./inPage";

const ORIGIN = "https://note-editor.test";
const PAGE =
  "../../../apps/web/src/components/text-editor/__tests__/editorPage.ts";
const HTML = `<!doctype html><link rel="stylesheet" href="/editorPage.css"><style>.not-shown { display: none }</style><body><script type="module" src="/editorPage.js"></script>`;

/** The editor and its page as one script and one style sheet. */
const buildPage = () => {
  const outdir = mkdtempSync(join(tmpdir(), "teak-note-editor-"));
  try {
    execFileSync(
      "bun",
      [
        "--no-env-file",
        "build",
        fileURLToPath(import.meta.resolve(PAGE)),
        "--target=browser",
        "--conditions=production",
        '--define=process.env.NODE_ENV="production"',
        "--define=import.meta.env.DEV=false",
        `--outdir=${outdir}`,
      ],
      { stdio: "pipe" }
    );
    return {
      css: readFileSync(join(outdir, "editorPage.css"), "utf8"),
      js: readFileSync(join(outdir, "editorPage.js"), "utf8"),
    };
  } finally {
    rmSync(outdir, { force: true, recursive: true });
  }
};
let built: ReturnType<typeof buildPage> | undefined;

const openPage = (browser: Browser) =>
  Effect.gen(function* () {
    built ??= buildPage();
    const { css, js } = built;
    yield* Effect.promise(() =>
      browser.route("**/*", (route) => {
        const { url } = route.request;
        if (url.endsWith(".js")) {
          return route.fulfill({ body: js, contentType: "text/javascript" });
        }
        return url.endsWith(".css")
          ? route.fulfill({ body: css, contentType: "text/css" })
          : route.fulfill({ body: HTML, contentType: "text/html" });
      })
    );
    yield* Effect.promise(() => browser.goto(`${ORIGIN}/`));
    yield* Effect.promise(() =>
      expect
        .poll(() => browser.evaluate(() => Boolean(window.teakEditor)))
        .toBe(true)
    );
    const isMac = yield* Effect.promise(() =>
      browser.evaluate(() => /Mac|iP/u.test(navigator.platform))
    );
    return (keys: string) =>
      keys
        .replaceAll("Mod", isMac ? "Meta" : "Control")
        .replaceAll("Word", isMac ? "Alt" : "Control")
        .split(" ");
  });

const take = async (
  browser: Browser,
  keysOf: (keys: string) => string[],
  step: Step
) => {
  if ("copyPaste" in step) {
    await browser.evaluate(inPage.takeClipboard, step.copyPaste);
    if (step.at) {
      await browser.evaluate(inPage.placeCaret, [step.at, null]);
    }
    await browser.evaluate(inPage.nextFrame);
    await browser.evaluate(inPage.pasteClipboard);
  } else if ("at" in step) {
    await browser.evaluate(inPage.placeCaret, [step.at, step.to ?? null]);
    await browser.evaluate(inPage.nextFrame);
  } else if ("type" in step) {
    await browser.keyboard.type(step.type);
  } else if ("press" in step) {
    for (const key of keysOf(step.press)) {
      await browser.keyboard.press(key);
    }
  } else if ("paste" in step) {
    await browser.evaluate(inPage.paste, [step.paste, step.html ?? ""]);
  } else if ("compose" in step) {
    await browser.evaluate(inPage.compose, [[...step.compose], step.final]);
  } else if ("underline" in step) {
    await browser.evaluate(inPage.underline, step.underline);
    await browser.evaluate(inPage.nextFrame);
  } else if ("rewrite" in step) {
    await browser.evaluate(inPage.rewrite, [...step.rewrite]);
  } else if ("correct" in step) {
    await browser.evaluate(inPage.correctWord, [...step.correct]);
  } else if ("deleteAnyway" in step) {
    for (let left = step.deleteAnyway; left > 0; left -= 1) {
      await browser.evaluate(inPage.deleteAnyway);
      await browser.evaluate(inPage.nextFrame);
    }
  } else if ("click" in step) {
    await browser.locator(step.click).first().click();
  } else if ("slideTo" in step) {
    await browser.evaluate(inPage.slideCaret, step.slideTo);
    await browser.evaluate(inPage.nextFrame);
  } else {
    await browser.evaluate((next: string) => {
      window.teakEditor.sync(next);
      return null;
    }, step.sync);
  }
};

/** What the note holds once a case's steps are taken. */
const play = async (
  browser: Browser,
  keysOf: (keys: string) => string[],
  { cardLinks, note, steps }: EditorCase
) => {
  await browser.evaluate(inPage.open, [note, Boolean(cardLinks)]);
  await expect.poll(() => browser.evaluate(inPage.isOpen)).toBe(true);
  for (const step of steps) {
    await take(browser, keysOf, step);
  }
  await browser.evaluate(inPage.nextFrame);
  return {
    caret: await browser.evaluate(inPage.readCaret),
    saves: await browser.evaluate(() => window.teakEditor.read().value),
  };
};

for (const [area, cases] of editorCases) {
  test(`note editor: ${area}`, ({ browser }) =>
    runPage(
      Effect.gen(function* () {
        const keysOf = yield* openPage(browser);
        const found: Record<string, unknown> = {};
        const wanted: Record<string, unknown> = {};
        for (const one of cases) {
          const { caret, saves } = yield* Effect.promise(() =>
            play(browser, keysOf, one)
          );
          // Every case at once, so a run names all that broke.
          found[one.name] = one.caret ? { caret, saves } : { saves };
          wanted[one.name] = one.caret
            ? { caret: one.caret, saves: one.saves }
            : { saves: one.saves };
        }
        yield* Effect.sync(() => expect(found).toEqual(wanted));
      })
    ));
}
