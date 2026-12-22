import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Effect } from "effect";
import { effectTest } from "../effect/suite";
import { createAccount, gotoApp } from "../helpers/app";
import { type Browser, expect, type Screen } from "../helpers/test";

// axe runs inside the page. An init script is added by the driver, not the
// page, so the app's Content-Security-Policy doesn't block it.
const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8"
);

const waitForReadySurface = Effect.fnUntraced(function* (
  path: string,
  browser: Browser,
  screen: Screen
) {
  if (path === "/") {
    const composer = browser
      .locator('form[data-card-creation-status="ready"]')
      .getByRole("textbox", "Markdown content");
    yield* Effect.promise(() => expect(composer).toBeVisible());
    yield* Effect.promise(() => expect(composer).toBeEnabled());
  } else {
    yield* Effect.promise(() =>
      expect(
        screen.getByRole("heading", "Settings", { exact: false, level: 1 })
      ).toBeVisible()
    );
    yield* Effect.promise(() =>
      expect(
        browser.locator('[data-slot="setting-value-skeleton"]')
      ).toHaveCount(0)
    );
    // The account values arrive after the heading, and a page that has not
    // drawn its skeletons yet has no animation to wait for. Wait for a
    // loaded value, so the fade below is the one axe must not catch.
    yield* Effect.promise(() =>
      expect(screen.getByRole("progressbar", "Cards used")).toBeVisible()
    );
  }
  yield* Effect.promise(() =>
    expect
      .poll(
        () =>
          browser.evaluate(() =>
            document.getAnimations().every((animation) => {
              const timing = (
                animation.effect as KeyframeEffect | null
              )?.getTiming();
              return (
                animation.playState !== "running" ||
                timing?.iterations === Number.POSITIVE_INFINITY
              );
            })
          ),
        { timeout: 10_000 }
      )
      .toBe(true)
  );
});

const seriousViolations = (browser: Browser) =>
  Effect.promise(() =>
    browser.evaluate(async () => {
      const { axe } = window as unknown as {
        axe: {
          run: (
            context: Document,
            options: object
          ) => Promise<{
            violations: Array<{
              id: string;
              impact?: string | null;
              nodes: Array<{ target: Array<string | string[]> }>;
            }>;
          }>;
        };
      };
      const results = await axe.run(document, {
        resultTypes: ["violations"],
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
      });
      return results.violations
        .filter((item) => ["serious", "critical"].includes(item.impact ?? ""))
        .map((item) => ({
          id: item.id,
          impact: item.impact ?? null,
          nodes: item.nodes.map((node) => node.target),
        }));
    })
  );

for (const path of ["/", "/settings"]) {
  effectTest(
    `axe serious/critical scan ${path}`,
    { timeout: 180_000 },
    ({ browser, screen }) =>
      Effect.gen(function* () {
        yield* createAccount({ browser, screen }, "a11y");
        yield* Effect.promise(() => browser.addInitScript(axeSource));
        yield* gotoApp(browser, path);
        yield* waitForReadySurface(path, browser, screen);
        expect(yield* seriousViolations(browser)).toEqual([]);
      })
  );
}
