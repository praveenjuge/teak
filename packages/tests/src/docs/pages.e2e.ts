import { Effect } from "effect";
import { runPage } from "../effect/page";
import { published } from "../helpers/env";
import { expect, test } from "../helpers/test";

for (const path of [
  "/docs/",
  "/docs/api/",
  "/docs/mcp/",
  "/docs/cli/",
  "/docs/apple/",
  "/reference/",
]) {
  test(`docs key page ${path}`, ({ app, browser }) =>
    runPage(
      Effect.gen(function* () {
        yield* Effect.promise(() => app.open(path));
        yield* Effect.promise(() =>
          expect(browser.locator("h1")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(browser.locator("body")).toContainText(
            /Teak|API|MCP|CLI|Reference|Health|iPhone/
          )
        );
      })
    ));
}

test("docs Orama search index is published", () =>
  runPage(
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        fetch(`${published.siteUrl}/blume-search.json`)
      );
      expect(response.status).toBe(200);
      const payload = yield* Effect.promise(() => response.json());
      expect(payload).toBeTruthy();
    })
  ));

test("docs llms.txt is published", () =>
  runPage(
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        fetch(`${published.siteUrl}/llms.txt`)
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.text());
      expect(body).toContain("Teak");
      expect(body).toContain("/docs/api");
    })
  ));

test("changelog renders Blume release notes", ({ app, browser, screen }) =>
  runPage(
    Effect.gen(function* () {
      yield* Effect.promise(() => app.open("/changelog/"));

      const releaseNotes = browser.locator("[data-blume-update]").first();
      yield* Effect.promise(() => expect(releaseNotes).toBeVisible());
      const releaseLink = releaseNotes.getByRole("link").first();
      yield* Effect.promise(() => expect(releaseLink).toHaveText(/\S/));
      yield* Effect.promise(() =>
        expect(releaseLink).toHaveAttribute(
          "href",
          /^\/changelog\/[a-z0-9-]+\/?$/
        )
      );
      yield* Effect.promise(() =>
        expect(
          browser.locator("[data-blume-update] >> nth=0 >> li")
        ).not.toHaveCount(0)
      );
      const title = yield* Effect.promise(() => releaseLink.textContent());
      expect(title, "the release link's text").toMatch(/\S/);
      yield* Effect.promise(() => releaseLink.click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", title ?? "")).toBeVisible()
      );
    })
  ));

test("public docs describe file uploads and card type detection", ({
  app,
  browser,
}) =>
  runPage(
    Effect.gen(function* () {
      const body = browser.locator("body");
      yield* Effect.promise(() => app.open("/docs/api/"));
      yield* Effect.promise(() =>
        expect(body).toContainText("Files can be up to 100 MB")
      );
      yield* Effect.promise(() =>
        expect(body).toContainText(
          "Without cardType, POST /v1/cards detects links, quotes, and palettes"
        )
      );

      yield* Effect.promise(() => app.open("/docs/cli/"));
      yield* Effect.promise(() =>
        expect(body).toContainText("teak add detects what you give it")
      );

      yield* Effect.promise(() => app.open("/docs/mcp/"));
      yield* Effect.promise(() =>
        expect(body).toContainText("teak_v1_create_card")
      );
      yield* Effect.promise(() =>
        expect(
          browser.locator('a[href="/docs/api#create-behavior"]').first()
        ).toBeVisible()
      );

      yield* Effect.promise(() => app.open("/docs/extension/"));
      yield* Effect.promise(() =>
        expect(body).toContainText("Save Asset to Teak")
      );
      yield* Effect.promise(() =>
        expect(body).toContainText("For a local file up to 100 MB")
      );
    })
  ));

for (const old of ["/docs/mac", "/docs/mobile"]) {
  test(`docs ${old} redirects permanently to the Apple apps page`, () =>
    runPage(
      Effect.gen(function* () {
        const response = yield* Effect.promise(() =>
          fetch(`${published.siteUrl}${old}`, {
            redirect: "manual",
          })
        );
        expect(response.status).toBe(301);
        expect(
          new URL(response.headers.get("location") ?? "", published.siteUrl)
            .pathname
        ).toMatch(/^\/docs\/apple\/?$/);
      })
    ));
}

test("the Apple apps page covers iPhone, iPad and Mac", ({
  app,
  browser,
  screen,
}) =>
  runPage(
    Effect.gen(function* () {
      yield* Effect.promise(() => app.open("/docs/apple/"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Apple Apps")).toBeVisible()
      );
      const body = browser.locator("body");
      yield* Effect.promise(() =>
        expect(body).toContainText(
          "Teak is one App Store app for iPhone, iPad and Mac"
        )
      );
      yield* Effect.promise(() =>
        expect(body).toContainText("Keyboard shortcuts on a Mac")
      );
      yield* Effect.promise(() => expect(body).toContainText("Share sheet"));
    })
  ));

test("the API guide lists every operation, linked to its reference page", ({
  app,
  browser,
  screen,
}) =>
  runPage(
    Effect.gen(function* () {
      yield* Effect.promise(() => app.open("/docs/api/"));
      yield* Effect.promise(() =>
        expect(
          browser.locator('a[href="/reference/operations/list-cards"]').first()
        ).toHaveText("List cards")
      );
      yield* Effect.promise(() =>
        expect(
          browser
            .locator('a[href="/reference/operations/list-api-keys"]')
            .first()
        ).toHaveText("List API keys")
      );
      yield* Effect.promise(() =>
        browser
          .locator('a[href="/reference/operations/list-api-keys"]')
          .first()
          .click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "List API keys")).toBeVisible()
      );
    })
  ));

test("docs header keeps a signed-in visitor's Open Teak across sidebar navigation", ({
  app,
  browser,
}) =>
  runPage(
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        browser.setCookies([
          { url: published.siteUrl, name: "teak_session_hint", value: "1" },
        ])
      );
      yield* Effect.promise(() => app.open("/docs/workspaces"));
      const openTeak = browser.locator("header a[data-signed-in-only]");
      const login = browser.locator("header a[data-signed-out-only]").first();
      yield* Effect.promise(() => expect(openTeak).toBeVisible());
      yield* Effect.promise(() => expect(login).toBeHidden());

      // Blume moves between docs pages client-side, swapping <html>'s attributes.
      yield* Effect.promise(() =>
        browser
          .locator('[aria-label="Primary"] a[href="/docs/architecture"]')
          .click()
      );
      yield* Effect.promise(() =>
        expect(browser.locator("h1")).toContainText("Architecture")
      );
      yield* Effect.promise(() => expect(openTeak).toBeVisible());
      yield* Effect.promise(() => expect(login).toBeHidden());
    })
  ));
