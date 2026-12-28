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
