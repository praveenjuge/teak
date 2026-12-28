import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { answer, pretend } from "../helpers/answers";
import { gotoApp, openSecurity } from "../helpers/app";
import { type Browser, describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const PAGES = [
  "/settings",
  "/settings/plan",
  "/settings/appearance",
  "/settings/integrations",
  "/settings/security",
  "/settings/data",
];

/** What draws a shadow, and each line drawn against its card's own border. */
const flaws = (browser: Browser) =>
  browser.evaluate(() => {
    const found: string[] = [];
    const name = (element: Element) =>
      `${element.tagName.toLowerCase()}.${element.className}`;
    // A closed menu is in the page too, but nobody sees it.
    const seen = (root?: Element | null) =>
      [...(root?.querySelectorAll("*") ?? [])].filter((element) =>
        element.checkVisibility({ visibilityProperty: true })
      );
    const content = document.querySelector('[data-slot="settings-content"]');
    for (const element of seen(content)) {
      if (getComputedStyle(element).boxShadow !== "none") {
        found.push(`shadow: ${name(element)}`);
      }
    }
    const cards =
      content?.querySelectorAll('[data-slot="settings-group"]') ?? [];
    for (const card of cards) {
      const { bottom, top } = card.getBoundingClientRect();
      for (const row of seen(card)) {
        const box = row.getBoundingClientRect();
        const { borderBottomWidth, borderTopWidth } = getComputedStyle(row);
        const wide = box.width > card.clientWidth - 2;
        if (
          wide &&
          ((borderBottomWidth !== "0px" && bottom - box.bottom < 2) ||
            (borderTopWidth !== "0px" && box.top - top < 2))
        ) {
          found.push(`double line: ${name(row)}`);
        }
      }
    }
    return { cards: cards.length, found };
  });

/** How wide the solid ring and the faint halo around the focus are, in px. */
const focusOf = (browser: Browser) =>
  browser.evaluate(() => {
    const style = getComputedStyle(document.activeElement ?? document.body);
    const outline =
      style.outlineStyle === "solid"
        ? Number.parseFloat(style.outlineWidth)
        : 0;
    let band = outline;
    let halo = 0;
    for (const [, color = "", width = "0"] of style.boxShadow.matchAll(
      /((?:oklab|oklch|rgba?|color)\([^)]*\)) 0px 0px 0px ([\d.]+)px/g
    )) {
      const faint = /[/,] ?0?\.\d+\)$/.test(color);
      if (faint) {
        halo = Math.max(halo, Number(width));
      } else {
        band = Math.max(band, Number(width));
      }
    }
    return { band, halo };
  });

const pressAt = Effect.fnUntraced(function* (
  browser: Browser,
  x: number,
  y: number
) {
  yield* Effect.promise(() => browser.mouse.move(x, y));
  yield* Effect.promise(() => browser.mouse.down());
  yield* Effect.promise(() => browser.mouse.up());
});

describe("Settings: how it looks", () => {
  for (const width of [1280, 390]) {
    test(`no page has a shadow or a double line at a card's edge at ${width} px`, ({
      browser,
      webAccount: _signedIn,
    }) =>
      runSpec(
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            browser.setViewport({ height: 900, width })
          );
          const all: string[] = [];
          for (const page of PAGES) {
            yield* gotoApp(browser, page);
            yield* Effect.promise(() =>
              expect(
                browser.locator('[data-slot="settings-group"]').first()
              ).toBeVisible({ timeout: 30_000 })
            );
            const { cards, found } = yield* Effect.promise(() =>
              flaws(browser)
            );
            expect(cards).toBeGreaterThan(0);
            all.push(...found.map((flaw) => `${page} ${flaw}`));
          }
          expect([...new Set(all)]).toEqual([]);
        })
      ));
  }

  test("focus is a thin, quiet ring on fields and buttons", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* openSecurity({ browser, screen });
        const remove = screen.getByRole("button", "Delete your account");
        yield* Effect.promise(() => remove.click());
        const field = screen.getByRole("textbox");
        yield* Effect.promise(() => expect(field).toBeFocused());
        // A field keeps its border and gets a faint halo, never a solid band.
        yield* Effect.promise(() =>
          expect.poll(() => focusOf(browser)).toEqual({ band: 0, halo: 3 })
        );
        yield* Effect.promise(() => browser.keyboard.press("Tab"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Cancel")).toBeFocused()
        );
        yield* Effect.promise(() =>
          expect.poll(() => focusOf(browser)).toEqual({ band: 2, halo: 0 })
        );
      })
    ));

  test("the whole Keyboard shortcuts row opens the list", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings");
        const row = browser.locator("#shortcuts");
        yield* Effect.promise(() => expect(row).toBeVisible());
        const at = yield* Effect.promise(() => row.boundingBox());
        // The words, not the key at the row's other end.
        yield* pressAt(browser, (at?.x ?? 0) + 30, (at?.y ?? 0) + 10);
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog", "Keyboard shortcuts")).toBeVisible()
        );
      })
    ));

  test("a toast is one line where there is room", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings/data");
        const start = screen.getByRole("button", "Start export");
        yield* Effect.promise(() => start.click());
        const words = screen.getByText(
          "Export started. We'll prepare your archive in the background."
        );
        yield* Effect.promise(() => expect(words).toBeVisible());
        const said = yield* Effect.promise(() => words.boundingBox());
        expect(said?.height ?? 0).toBeLessThan(25);
      })
    ));

  test("all of the import dialog's file area opens the picker", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings/data");
        yield* Effect.promise(() =>
          screen.getByRole("button", "Start import").click()
        );
        const dialog = screen.getByRole("dialog", "Import cards");
        const hint = dialog.getByText("Up to 20 MB.", { exact: false });
        yield* Effect.promise(() => expect(hint).toBeVisible());
        const box = yield* Effect.promise(() => hint.boundingBox());
        const under = yield* Effect.promise(() =>
          browser.evaluate(
            ({ x, y }) => document.elementFromPoint(x, y)?.textContent ?? null,
            { x: (box?.x ?? 0) + 4, y: (box?.y ?? 0) + 4 }
          )
        );
        expect(under).toBe("Choose file");
      })
    ));

  test("every connected app shows its own logo", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const logos = {
          ChatGPT: "chatgpt.svg",
          "Chrome extension": "chrome.svg",
          Claude: "claude.svg",
          "External app": "mcp.svg",
        };
        yield* pretend(browser, "GET", "/v1/connections*", {
          json: {
            items: Object.keys(logos).map((name) => ({
              clientId: name,
              connectedAt: 1,
              consentId: name,
              lastUsedAt: 1,
              name,
            })),
            pageInfo: { hasMore: false, nextCursor: null },
          },
        });
        yield* openSecurity({ browser, screen });
        const apps = screen.getByRole("region", "Connected apps");
        yield* Effect.promise(() =>
          expect(apps.getByRole("listitem")).toHaveCount(4)
        );
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.evaluate(() =>
                [...document.querySelectorAll("#connected-apps li")].map(
                  (row) => {
                    const image = row.querySelector("img");
                    // A file that is missing draws nothing.
                    return image && image.naturalWidth > 0
                      ? (image.src.split("/").at(-1) ?? null)
                      : null;
                  }
                )
              )
            )
            .toEqual(Object.values(logos))
        );
      })
    ));

  test("API keys come before the apps, and a long device list starts folded", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* openSecurity({ browser, screen }, "API keys");
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(() =>
              [
                ...document.querySelectorAll('[data-slot="settings-section"]'),
              ].map(({ id }) => id)
            )
          )
        ).toEqual(["save-by-email", "api-keys", "apps"]);

        yield* pretend(browser, "GET", "/v1/connections*", {
          json: { items: [], pageInfo: { hasMore: false, nextCursor: null } },
        });
        yield* answer(browser, "GET", "/v1/sessions*", (body) => {
          const [first] = body.items as { id: string }[];
          return {
            ...body,
            items: [
              first,
              ...Array.from({ length: 5 }, (_, index) => ({
                ...first,
                current: false,
                id: `session_${index}`,
              })),
            ],
          };
        });
        yield* openSecurity({ browser, screen });
        const devices = screen.getByRole("region", "Devices");
        const rows = devices.getByRole("listitem");
        yield* Effect.promise(() =>
          expect(rows).toHaveCount(3, { timeout: 30_000 })
        );
        const more = devices.getByRole("button", "Show more devices");
        yield* Effect.promise(() => more.click());
        yield* Effect.promise(() => expect(rows).toHaveCount(6));
        yield* Effect.promise(() => expect(more).toHaveCount(0));
        yield* Effect.promise(() =>
          expect(rows.nth(3).getByRole("button", /^Sign out/)).toBeFocused()
        );
      })
    ));
});
