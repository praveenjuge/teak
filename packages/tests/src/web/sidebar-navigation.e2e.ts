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

const pathOf = async (url: Promise<string>) => {
  const href = await url;
  const { search } = new URL(href);
  const pathname = appPathname(href);
  return `${pathname}${search}`;
};

test("the sidebar opens each view, with back and forward", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/");
  await expectVault({ browser, screen });
  await expect(screen.getByRole("link", "Everything")).toHaveAttribute(
    "aria-current",
    "page"
  );

  for (const view of VIEWS) {
    await screen.getByRole("link", view.name).click();
    await expect(screen.getByPlaceholder(view.placeholder)).toBeVisible();
    expect(await pathOf(browser.url())).toBe(view.path);
    await expect(screen.getByRole("link", view.name)).toHaveAttribute(
      "aria-current",
      "page"
    );
    if (view.empty) {
      await expect(screen.getByText(view.empty)).toBeVisible();
    }
  }

  await browser.back();
  await expect(screen.getByPlaceholder("Search archive")).toBeVisible();
  await browser.back();
  await expect(screen.getByPlaceholder("Search favorites")).toBeVisible();
  await browser.forward();
  await expect(screen.getByPlaceholder("Search archive")).toBeVisible();

  await screen.getByRole("button", "View").click();
  await screen.getByRole("menuitemcheckbox", "Image").click();
  await expect(browser).toHaveURL(/\/archive\?type=image$/);
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("button", "View: Image")).toBeVisible();
  await browser.back();
  await expect(browser).toHaveURL(/\/archive$/);
});

test("quick commands in search open their view", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/");
  await expectVault({ browser, screen });
  const search = screen.getByRole("combobox");
  await search.fill("fav");
  await expect(browser).toHaveURL(/\?q=fav$/);
  await search.press("Enter");
  await expect(screen.getByPlaceholder("Search favorites")).toBeVisible();
  expect(await pathOf(browser.url())).toBe("/favorites");
  await browser.back();
  await expect(screen.getByRole("combobox")).toHaveValue("");
  expect(await pathOf(browser.url())).toBe("/");
  await browser.forward();
  await expect(screen.getByPlaceholder("Search favorites")).toBeVisible();

  await screen.getByRole("combobox").fill("favorites");
  await screen.getByRole("combobox").press("Enter");
  await expect(screen.getByPlaceholder("Search everything")).toBeVisible();
  expect(await pathOf(browser.url())).toBe("/");
});

test("the collapsed sidebar is remembered across reloads", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/");
  await expectVault({ browser, screen });
  const sidebar = browser.locator('[data-slot="sidebar"][data-state]');
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await screen.getByRole("button", "Collapse sidebar").click();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(screen.getByRole("button", "Keep sidebar open")).toBeVisible();
  await expect(screen.getByRole("button", "Toggle sidebar")).toHaveCount(0);
  await reloadApp(browser);
  await expectVault({ browser, screen });
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  // Collapsed, a link shows only its icon, so hovering it names it.
  const tooltip = browser.locator(
    '[data-slot="tooltip-content"][data-open]:has-text("Trash")'
  );
  await screen.getByRole("link", "Trash").hover();
  await expect(tooltip).toBeVisible();
  await screen.getByRole("link", "Trash").click();
  await expect(tooltip).toHaveCount(0);
  await expect(screen.getByPlaceholder("Search Trash")).toBeVisible();
});

test("dragging the sidebar's edge resizes it, and double-clicking resets it", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/");
  await expectVault({ browser, screen });
  const width = () =>
    browser.evaluate(
      () =>
        document
          .querySelector('[data-slot="sidebar-container"]')
          ?.getBoundingClientRect().width ?? null
    );
  await expect.poll(width).toBe(224);
  await browser.mouse.move(224, 400);
  await browser.mouse.down();
  await browser.mouse.move(240, 400);
  await browser.mouse.move(260, 400);
  await browser.mouse.up();
  await expect.poll(width).toBe(260);
  await reloadApp(browser);
  await expectVault({ browser, screen });
  await expect.poll(width).toBe(260);
  await browser.locator('[data-sidebar="rail"]').dblclick();
  await expect.poll(width).toBe(224);
});

test("on a phone the sidebar is a drawer that closes after navigating", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await browser.setViewport({ width: 390, height: 844 });
  await gotoApp(browser, "/");
  await expectVault({ browser, screen });
  const drawer = browser.locator('[data-mobile="true"]');
  const toggle = screen.getByRole("button", "Toggle sidebar");
  // Cards arrive server-rendered, so they cannot prove hydration. The
  // toggle's aria-expanded mirrors the desktop sidebar (default open)
  // until the isMobile effect flips it to the closed mobile drawer; the
  // flip proves the provider state the click reads, not that the whole
  // page finished hydrating.
  await expect(toggle).toHaveAttribute("aria-expanded", "false", {
    timeout: 30_000,
  });
  await toggle.click();
  await expect(drawer).toBeVisible({ timeout: 30_000 });
  await expect(drawer.getByRole("link", "Everything")).toBeFocused();
  await browser.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(toggle).toBeFocused();

  await screen.getByRole("button", "Toggle sidebar").click();
  await drawer.getByRole("link", "Archive").click();
  await expect(drawer).toHaveCount(0);
  await expect(
    screen.getByRole("heading", "Archive", { level: 1 })
  ).toBeVisible();
});
