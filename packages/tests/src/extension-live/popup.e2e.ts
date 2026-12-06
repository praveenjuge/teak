import { openExtensionPage, serveHtml } from "../config/extension";
import { apiFetch } from "../helpers/api";
import { createApiAccount } from "../helpers/app";
import { env } from "../helpers/env";
import {
  type Browser,
  describe,
  expect,
  type Screen,
  test,
} from "../helpers/test";

// Runs the development build `src/config/extension.ts` makes for the local
// stack, loaded into Chromium. The emulator has no WorkOS Connect, so the
// sign-in the popup's OAuth flow would store is written straight into the
// extension's storage, with a Teak API key as its access token.

// The page functions below run in the extension's own pages, where chrome.*
// exists; this workspace has no types for it.
declare const chrome: any;

const openPopup = () => openExtensionPage("popup.html");

const signInExtension = async (browser: Browser, screen: Screen) => {
  const { apiKey } = await createApiAccount("extension");
  const me = (await (await apiFetch("/v1/me", apiKey)).json()) as {
    id?: string;
    data?: { id: string };
  };
  const userId = me.data?.id ?? me.id ?? "";
  expect(userId, "the account's id from /v1/me").toBeTruthy();
  await openPopup();
  // A development build keys its sign-in by the API origin it was built for.
  await browser.evaluate(
    async ({ apiKey: accessToken, site, issuer, userId: owner }) => {
      await chrome.storage.local.set({
        [`teakOAuthCredentials:${site}`]: {
          accessToken,
          refreshToken: "unused",
          expiresAt: Date.now() + 3_600_000,
          siteUrl: site,
          issuer,
          clientId: "client_local",
          userId: owner,
        },
        [`teakOAuthOwner:${site}`]: owner,
        teakOAuthState: {
          authenticated: true,
          pending: false,
          changedAt: Date.now(),
        },
      });
      return null;
    },
    {
      apiKey,
      issuer: new URL(env.emulatorUrl).origin,
      // The API base, path included (`teakSite` in the extension).
      site: env.apiUrl.replace(/\/+$/u, ""),
      userId,
    }
  );
  // Every popup load reads the active tab once, shortly after it opens. Let
  // this one read its own tab, which it can't save, so it can't save a page
  // a test opens next.
  await browser.reload();
  await expect(screen.getByText("Can't save this page")).toBeVisible({
    timeout: 30_000,
  });
  return apiKey;
};

/** Answers example.com pages from the test, so no save needs the internet. */
const serveExamplePages = () =>
  serveHtml(
    /^https:\/\/example\.com\//,
    "<!doctype html><title>Example page</title><h1>Example page</h1>"
  );

/**
 * Opens `url` in a new active tab and, once the tab shows it, reloads the
 * popup's own tab behind it, so the popup, as when its toolbar icon is
 * clicked, saves that active tab.
 */
const openPopupOn = async (browser: Browser, url: string) => {
  const tabId = await browser.evaluate(async (target) => {
    const tab: { id: number } = await chrome.tabs.create({
      url: target,
      active: true,
    });
    return tab.id;
  }, url);
  await expect
    .poll(() =>
      browser.evaluate(
        async (id) =>
          ((await chrome.tabs.get(id)) as { url?: string }).url ?? "",
        tabId
      )
    )
    .not.toBe("");
  await browser.reload();
};

const duplicateOf = async (apiKey: string, url: string) => {
  const response = await apiFetch(
    `/v1/cards/duplicate?url=${encodeURIComponent(url)}`,
    apiKey
  );
  return ((await response.json()) as { cardId: string | null }).cardId;
};

const pageUrl = (label: string) =>
  `https://example.com/?teak-e2e-${label}=${Date.now().toString(36)}`;

describe("browser extension popup", () => {
  test("signed out, it asks to sign in, set in Allo", async ({
    browser,
    screen,
  }) => {
    await openPopup();
    await expect(
      screen.getByRole("heading", "Save anything, anywhere")
    ).toBeVisible();
    await expect(screen.getByRole("button", "Sign in")).toBeVisible();
    expect(
      await browser.evaluate(() => getComputedStyle(document.body).fontFamily)
    ).toMatch(/^"?Allo/);
  });

  test("saves the active tab, closes, and says so again on a re-save", async ({
    browser,
    screen,
  }) => {
    const apiKey = await signInExtension(browser, screen);
    await serveExamplePages();
    const url = pageUrl("save");

    await openPopupOn(browser, url);
    await expect(screen.getByText("Saved to Teak")).toBeVisible({
      timeout: 30_000,
    });
    await expect
      .poll(() =>
        browser.evaluate(
          () => document.documentElement.dataset.teakClosed ?? ""
        )
      )
      .toBe("true");
    await expect.poll(() => duplicateOf(apiKey, url)).toBeTruthy();
    const cardId = await duplicateOf(apiKey, url);

    await browser.reload();
    await expect(screen.getByText("Already in your Teak")).toBeVisible({
      timeout: 30_000,
    });
    expect(await duplicateOf(apiKey, url)).toBe(cardId);
  });

  test("marks a saved page's tab as already in Teak", async ({
    browser,
    screen,
  }) => {
    await signInExtension(browser, screen);
    await serveExamplePages();
    const url = pageUrl("badge");
    await openPopupOn(browser, url);
    await expect(screen.getByText("Saved to Teak")).toBeVisible({
      timeout: 30_000,
    });

    const badge = () =>
      browser.evaluate(async (target) => {
        const tabs: { id?: number; url?: string; pendingUrl?: string }[] =
          await chrome.tabs.query({});
        const tab = tabs.find(
          (candidate) =>
            candidate.url === target || candidate.pendingUrl === target
        );
        if (!tab?.id) {
          return null;
        }
        return {
          text: await chrome.action.getBadgeText({ tabId: tab.id }),
          title: await chrome.action.getTitle({ tabId: tab.id }),
        };
      }, url);
    await expect
      .poll(badge, { timeout: 30_000 })
      .toEqual({ text: "✓", title: "Already in Teak" });
  });

  test("refuses a browser page and offers an upload instead", async ({
    browser,
    screen,
  }) => {
    await signInExtension(browser, screen);
    await openPopupOn(browser, "chrome://version");
    await expect(screen.getByText("Can't save this page")).toBeVisible({
      timeout: 30_000,
    });
  });
});
