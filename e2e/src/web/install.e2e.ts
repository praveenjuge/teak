import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import {
  appHref,
  appPath,
  gotoApp,
  noteEditor,
  reloadApp,
} from "../helpers/app";
import { E2E_PASSWORD } from "../helpers/env";
import { type Browser, describe } from "../helpers/test";
import type { EditorLibrary } from "./editor-library";
import { expect, serviceWorkerTest as test } from "./fixtures";

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

const share = (browser: Browser, marker: string) =>
  Effect.promise(() =>
    browser.evaluate(
      ({
        action,
        marker,
        png,
      }: {
        action: string;
        marker: string;
        png: string;
      }) => {
        const form = document.createElement("form");
        form.method = "post";
        form.action = action;
        form.enctype = "multipart/form-data";
        const field = (name: string, value: string) => {
          const input = document.createElement("input");
          input.name = name;
          input.value = value;
          form.append(input);
        };
        field("title", "A shared page");
        field("text", `Notes on ${marker}`);
        field("url", `https://example.com/${marker}`);
        const files = document.createElement("input");
        files.type = "file";
        files.name = "files";
        const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(
          new File([bytes], `${marker}.png`, { type: "image/png" })
        );
        files.files = transfer.files;
        form.append(files);
        document.body.append(form);
        form.submit();
        return null;
      },
      { action: appPath("/share"), marker, png: PNG_BASE64 }
    )
  );

const workerInPlace = (browser: Browser) =>
  Effect.promise(() =>
    expect
      .poll(
        () =>
          browser.evaluate(() => Boolean(navigator.serviceWorker.controller)),
        { timeout: 30_000 }
      )
      .toBe(true)
  );

const expectSharedDraft = Effect.fnUntraced(function* (
  browser: Browser,
  marker: string
) {
  const composer = noteEditor(browser);
  yield* Effect.promise(() =>
    expect(composer).toContainText(`Notes on ${marker}`, {
      timeout: 30_000,
    })
  );
  yield* Effect.promise(() => expect(composer).toContainText("A shared page"));
  yield* Effect.promise(() =>
    expect(composer).toContainText(`https://example.com/${marker}`)
  );
  yield* Effect.promise(() =>
    expect.poll(() => browser.evaluate(() => window.location.search)).toBe("")
  );
});

/**
 * The test shares from a browser tab, not the installed app's window, so the
 * library asks before saving the files a page posted (`useSharedFiles`).
 */
const sharePrompt = (browser: Browser) =>
  browser
    .locator('[data-slot="toast"]')
    .filter({ hasText: "Save the shared file to Teak?" })
    .getByRole("button", "Save");

const confirmSharedFiles = Effect.fnUntraced(function* (browser: Browser) {
  yield* Effect.promise(() => sharePrompt(browser).click({ timeout: 60_000 }));
  // The button goes; the keyboard's place doesn't, with the note open or not.
  yield* Effect.promise(() => expect(sharePrompt(browser)).toHaveCount(0));
  yield* Effect.promise(() =>
    expect
      .poll(() =>
        browser.evaluate(() => document.activeElement !== document.body)
      )
      .toBe(true)
  );
});

const expectUploaded = (library: EditorLibrary, marker: string) =>
  Effect.promise(() =>
    expect
      .poll(
        () =>
          runSpec(
            Effect.promise(() =>
              library.client.cards.list({ include: "metadata" })
            ).pipe(
              Effect.map((value) =>
                value.items.some((card) => card.fileName === `${marker}.png`)
              )
            )
          ),
        { timeout: 60_000 }
      )
      .toBe(true)
  );

describe("Installed web app", () => {
  test("the manifest makes the app installable and a share target", ({
    browser,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        const manifest = yield* Effect.promise(() =>
          browser.evaluate(async () => {
            const link = document.querySelector('link[rel="manifest"]');
            const response = await fetch(link?.getAttribute("href") ?? "");
            return response.json();
          })
        );
        expect(manifest).toMatchObject({
          name: "Teak",
          start_url: appHref("/"),
          display: "standalone",
          share_target: { action: appHref("/share"), method: "POST" },
        });
        const icons = yield* Effect.promise(() =>
          browser.evaluate(
            async (sources: string[]) =>
              Promise.all(
                sources.map(async (src) =>
                  (await fetch(src)).headers.get("content-type")
                )
              ),
            manifest.icons.map((icon: { src: string }) => icon.src)
          )
        );
        expect(icons).toEqual([
          "image/png",
          "image/png",
          "image/png",
          "image/png",
        ]);
      })
    ));

  // The harness routes requests, which makes Chromium bypass service workers,
  // so this reads the cache the worker fills; serving from it is covered by
  // apps/web/src/lib/share/__tests__/appAssetsWorker.test.ts.
  test(
    "the service worker keeps the app's scripts and styles for the next visit",
    {
      timeout: 120_000,
    },
    ({ browser, webAccount: _signedIn }) =>
      runSpec(
        Effect.gen(function* () {
          yield* gotoApp(browser, "/");
          yield* workerInPlace(browser);
          const kept = () =>
            Effect.promise(() =>
              browser.evaluate(async () => {
                const names = await caches.keys();
                const name = names.find((key) =>
                  key.startsWith("teak-app-assets")
                );
                if (!name) {
                  return [];
                }
                const keys = await (await caches.open(name)).keys();
                return keys.map((request) => new URL(request.url).pathname);
              })
            );
          yield* Effect.promise(() =>
            expect
              .poll(
                () =>
                  runSpec(
                    kept().pipe(
                      Effect.map((value) =>
                        value.some((path) => path.endsWith(".js"))
                      )
                    )
                  ),
                {
                  timeout: 30_000,
                }
              )
              .toBe(true)
          );
          expect(
            (yield* kept()).every((path) => path.includes("/assets/"))
          ).toBe(true);
        })
      )
  );

  test(
    "a share fills the composer and uploads its files",
    {
      timeout: 180_000,
    },
    ({ browser, library }) =>
      runSpec(
        Effect.gen(function* () {
          yield* gotoApp(browser, "/");
          yield* workerInPlace(browser);
          const marker = `shared${Date.now().toString(36)}`;
          yield* share(browser, marker);

          yield* expectSharedDraft(browser, marker);
          yield* Effect.promise(() =>
            expect(sharePrompt(browser)).toBeVisible({ timeout: 60_000 })
          );
          yield* reloadApp(browser);
          yield* confirmSharedFiles(browser);
          yield* expectUploaded(library, marker);
        })
      )
  );

  test(
    "a share while signed out continues after sign-in",
    {
      timeout: 180_000,
    },
    ({ browser, library, screen, webAccount }) =>
      runSpec(
        Effect.gen(function* () {
          yield* gotoApp(browser, "/settings");
          yield* workerInPlace(browser);
          yield* Effect.promise(() =>
            screen.getByRole("button", "Sign out").click()
          );
          yield* Effect.promise(() =>
            expect(screen.getByLabel("Email")).toBeVisible({ timeout: 30_000 })
          );

          const marker = `signedout${Date.now().toString(36)}`;
          yield* share(browser, marker);
          yield* Effect.promise(() =>
            expect(screen.getByLabel("Email")).toBeVisible({ timeout: 30_000 })
          );
          yield* Effect.promise(() =>
            screen.getByLabel("Email").fill(webAccount)
          );
          yield* Effect.promise(() =>
            screen.getByRole("button", "Continue").click()
          );
          yield* Effect.promise(() =>
            screen.getByLabel("Password").fill(E2E_PASSWORD)
          );
          yield* Effect.promise(() =>
            screen.getByRole("button", "Continue").click()
          );

          yield* expectSharedDraft(browser, marker);
          yield* confirmSharedFiles(browser);
          yield* expectUploaded(library, marker);
        })
      )
  );
});
