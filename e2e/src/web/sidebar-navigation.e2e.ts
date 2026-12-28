import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPathname, expectVault, gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const VIEWS = [
  {
    name: "Favorites",
    path: "/favorites",
    placeholder: "Search favorites",
    empty: null,
  },
  {
    name: "Archive",
    path: "/archive",
    placeholder: "Search archive",
    empty: "Nothing archived. Archive a card to keep it out of your library.",
  },
  {
    name: "Trash",
    path: "/trash",
    placeholder: "Search Trash",
    empty: "Trash is empty.",
  },
] as const;

const pathOf = Effect.fnUntraced(function* (url: Promise<string>) {
  const href = yield* Effect.promise(() => url);
  const { search } = new URL(href);
  const pathname = appPathname(href);
  return `${pathname}${search}`;
});

test("the sidebar opens each view, with back and forward", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", "Everything")).toHaveAttribute(
          "aria-current",
          "page"
        )
      );

      for (const view of VIEWS) {
        yield* Effect.promise(() =>
          screen.getByRole("link", view.name).click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByPlaceholder(view.placeholder)).toBeVisible()
        );
        expect(yield* pathOf(browser.url())).toBe(view.path);
        yield* Effect.promise(() =>
          expect(screen.getByRole("link", view.name)).toHaveAttribute(
            "aria-current",
            "page"
          )
        );
        if (view.empty) {
          yield* Effect.promise(() =>
            expect(screen.getByText(view.empty)).toBeVisible()
          );
        }
      }

      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search archive")).toBeVisible()
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search favorites")).toBeVisible()
      );
      yield* Effect.promise(() => browser.forward());
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search archive")).toBeVisible()
      );

      yield* Effect.promise(() => screen.getByRole("button", "View").click());
      yield* Effect.promise(() =>
        screen.getByRole("menuitemcheckbox", "Image").click()
      );
      yield* Effect.promise(() =>
        expect(browser).toHaveURL(/\/archive\?type=image$/)
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "View: Image")).toBeVisible()
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() => expect(browser).toHaveURL(/\/archive$/));
    })
  ));

test("quick commands in search open their view", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      const search = screen.getByRole("combobox");
      yield* Effect.promise(() => search.fill("fav"));
      yield* Effect.promise(() => expect(browser).toHaveURL(/\?q=fav$/));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search favorites")).toBeVisible()
      );
      expect(yield* pathOf(browser.url())).toBe("/favorites");
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect(screen.getByRole("combobox")).toHaveValue("")
      );
      expect(yield* pathOf(browser.url())).toBe("/");
      yield* Effect.promise(() => browser.forward());
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search favorites")).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("combobox").fill("favorites")
      );
      yield* Effect.promise(() => screen.getByRole("combobox").press("Enter"));
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search everything")).toBeVisible()
      );
      expect(yield* pathOf(browser.url())).toBe("/");
    })
  ));

test("the collapsed sidebar is remembered across reloads", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      const sidebar = browser.locator('[data-slot="sidebar"][data-state]');
      yield* Effect.promise(() =>
        expect(sidebar).toHaveAttribute("data-state", "expanded")
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "Collapse sidebar").click()
      );
      yield* Effect.promise(() =>
        expect(sidebar).toHaveAttribute("data-state", "collapsed")
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Keep sidebar open")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Toggle sidebar")).toHaveCount(0)
      );
      yield* reloadApp(browser);
      yield* expectVault({ browser, screen });
      yield* Effect.promise(() =>
        expect(sidebar).toHaveAttribute("data-state", "collapsed")
      );
      // Collapsed, a link shows only its icon, so hovering it names it.
      const tooltip = browser.locator(
        '[data-slot="tooltip-content"][data-open]:has-text("Trash")'
      );
      yield* Effect.promise(() => screen.getByRole("link", "Trash").hover());
      yield* Effect.promise(() => expect(tooltip).toBeVisible());
      yield* Effect.promise(() => screen.getByRole("link", "Trash").click());
      yield* Effect.promise(() => expect(tooltip).toHaveCount(0));
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search Trash")).toBeVisible()
      );
    })
  ));

test("dragging the sidebar's edge resizes it, and double-clicking resets it", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      const width = () =>
        browser.evaluate(
          () =>
            document
              .querySelector('[data-slot="sidebar-container"]')
              ?.getBoundingClientRect().width ?? null
        );
      yield* Effect.promise(() => expect.poll(width).toBe(224));
      yield* Effect.promise(() => browser.mouse.move(224, 400));
      yield* Effect.promise(() => browser.mouse.down());
      yield* Effect.promise(() => browser.mouse.move(240, 400));
      yield* Effect.promise(() => browser.mouse.move(260, 400));
      yield* Effect.promise(() => browser.mouse.up());
      yield* Effect.promise(() => expect.poll(width).toBe(260));
      yield* reloadApp(browser);
      yield* expectVault({ browser, screen });
      yield* Effect.promise(() => expect.poll(width).toBe(260));
      yield* Effect.promise(() =>
        browser.locator('[data-sidebar="rail"]').dblclick()
      );
      yield* Effect.promise(() => expect.poll(width).toBe(224));
    })
  ));

test("on a phone the sidebar is a drawer that closes after navigating", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        browser.setViewport({ width: 390, height: 844 })
      );
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      const drawer = browser.locator('[data-mobile="true"]');
      const toggle = screen.getByRole("button", "Toggle sidebar");
      // Cards arrive server-rendered, so they cannot prove hydration. The
      // toggle's aria-expanded mirrors the desktop sidebar (default open)
      // until the isMobile effect flips it to the closed mobile drawer; the
      // flip proves the provider state the click reads, not that the whole
      // page finished hydrating.
      yield* Effect.promise(() =>
        expect(toggle).toHaveAttribute("aria-expanded", "false", {
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() => toggle.click());
      yield* Effect.promise(() =>
        expect(drawer).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(drawer.getByRole("link", "Everything")).toBeFocused()
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(drawer).toHaveCount(0));
      yield* Effect.promise(() => expect(toggle).toBeFocused());

      yield* Effect.promise(() =>
        screen.getByRole("button", "Toggle sidebar").click()
      );
      yield* Effect.promise(() => drawer.getByRole("link", "Archive").click());
      yield* Effect.promise(() => expect(drawer).toHaveCount(0));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("heading", "Archive", { level: 1 })
        ).toBeVisible()
      );
    })
  ));
