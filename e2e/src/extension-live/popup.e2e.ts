import { Effect } from "effect";
import { openExtensionPage, serveHtml } from "../config/extension";
import { effectTest, runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import { createApiAccount } from "../helpers/app";
import { env } from "../helpers/env";
import { type Browser, describe, expect, type Screen } from "../helpers/test";

// Runs the development build `src/config/extension.ts` makes for the local
// stack, loaded into Chromium. The emulator has no WorkOS Connect, so the
// sign-in the popup's OAuth flow would store is written straight into the
// extension's storage, with a Teak API key as its access token.

// The page functions below run in the extension's own pages, where chrome.*
// exists; this workspace has no types for it.
declare const chrome: any;

const openPopup = (browser: Browser) =>
  openExtensionPage(browser, "popup.html");

const signInExtension = Effect.fnUntraced(function* (
  browser: Browser,
  screen: Screen
) {
  const { apiKey } = yield* createApiAccount("extension");
  const me = (yield* apiFetch("/v1/me", apiKey).pipe(
    Effect.flatMap((value) => Effect.promise(() => value.json()))
  )) as {
    id?: string;
    data?: { id: string };
  };
  const userId = me.data?.id ?? me.id ?? "";
  expect(userId, "the account's id from /v1/me").toBeTruthy();
  yield* openPopup(browser);
  yield* Effect.promise(() =>
    browser.evaluate(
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
        site: env.apiUrl.replace(/\/+$/u, ""),
        userId,
      }
    )
  );
  // Every popup load reads the active tab once, shortly after it opens. Let
  // this one read its own tab, which it can't save, so it can't save a page
  // a test opens next.
  yield* Effect.promise(() => browser.reload());
  yield* Effect.promise(() =>
    expect(screen.getByText("Can't save this page")).toBeVisible({
      timeout: 30_000,
    })
  );
  return apiKey;
});

const serveExamplePages = () =>
  serveHtml(
    /^https:\/\/example\.com\//,
    "<!doctype html><title>Example page</title><h1>Example page</h1>"
  );

const openPopupOn = Effect.fnUntraced(function* (
  browser: Browser,
  url: string
) {
  const tabId = yield* Effect.promise(() =>
    browser.evaluate(async (target) => {
      const tab: { id: number } = await chrome.tabs.create({
        url: target,
        active: true,
      });
      return tab.id;
    }, url)
  );
  yield* Effect.promise(() =>
    expect
      .poll(() =>
        browser.evaluate(
          async (id) =>
            ((await chrome.tabs.get(id)) as { url?: string }).url ?? "",
          tabId
        )
      )
      .not.toBe("")
  );
  yield* Effect.promise(() => browser.reload());
});

const duplicateOf = (apiKey: string, url: string) =>
  runSpec(
    Effect.gen(function* () {
      const response = yield* apiFetch(
        `/v1/cards/duplicate?url=${encodeURIComponent(url)}`,
        apiKey
      );
      return (
        (yield* Effect.promise(() => response.json())) as {
          cardId: string | null;
        }
      ).cardId;
    })
  );

const pageUrl = (label: string) =>
  `https://example.com/?teak-e2e-${label}=${Date.now().toString(36)}`;

describe("browser extension popup", () => {
  effectTest(
    "signed out, it asks to sign in, set in Allo",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        yield* openPopup(browser);
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("heading", "Save anything, anywhere")
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Sign in")).toBeVisible()
        );
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(() => getComputedStyle(document.body).fontFamily)
          )
        ).toMatch(/^"?Allo/);
      })
  );

  effectTest(
    "saves the active tab, closes, and says so again on a re-save",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const apiKey = yield* signInExtension(browser, screen);
        yield* serveExamplePages();
        const url = pageUrl("save");

        yield* openPopupOn(browser, url);
        yield* Effect.promise(() =>
          expect(screen.getByText("Saved to Teak")).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.evaluate(
                () => document.documentElement.dataset.teakClosed ?? ""
              )
            )
            .toBe("true")
        );
        yield* Effect.promise(() =>
          expect.poll(() => duplicateOf(apiKey, url)).toBeTruthy()
        );
        const cardId = yield* Effect.promise(() => duplicateOf(apiKey, url));

        yield* Effect.promise(() => browser.reload());
        yield* Effect.promise(() =>
          expect(screen.getByText("Already in your Teak")).toBeVisible({
            timeout: 30_000,
          })
        );
        expect(yield* Effect.promise(() => duplicateOf(apiKey, url))).toBe(
          cardId
        );
      })
  );

  effectTest(
    "marks a saved page's tab as already in Teak",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        yield* signInExtension(browser, screen);
        yield* serveExamplePages();
        const url = pageUrl("badge");
        yield* openPopupOn(browser, url);
        yield* Effect.promise(() =>
          expect(screen.getByText("Saved to Teak")).toBeVisible({
            timeout: 30_000,
          })
        );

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
        yield* Effect.promise(() =>
          expect
            .poll(badge, { timeout: 30_000 })
            .toEqual({ text: "✓", title: "Already in Teak" })
        );
      })
  );

  effectTest(
    "refuses a browser page and offers an upload instead",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        yield* signInExtension(browser, screen);
        yield* openPopupOn(browser, "chrome://version");
        yield* Effect.promise(() =>
          expect(screen.getByText("Can't save this page")).toBeVisible({
            timeout: 30_000,
          })
        );
      })
  );
});
