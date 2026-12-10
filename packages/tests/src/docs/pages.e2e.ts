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
  test(`docs key page ${path}`, async ({ app, browser }) => {
    await app.open(path);
    await expect(browser.locator("h1")).toBeVisible();
    await expect(browser.locator("body")).toContainText(
      /Teak|API|MCP|CLI|Reference|Health|iPhone/
    );
  });
}

test("docs Orama search index is published", async () => {
  const response = await fetch(`${published.siteUrl}/blume-search.json`);
  expect(response.status).toBe(200);
  const payload = await response.json();
  expect(payload).toBeTruthy();
});

test("docs llms.txt is published", async () => {
  const response = await fetch(`${published.siteUrl}/llms.txt`);
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain("Teak");
  expect(body).toContain("/docs/api");
});

test("changelog renders Blume release notes", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/changelog/");

  const releaseNotes = browser.locator("[data-blume-update]").first();
  await expect(releaseNotes).toBeVisible();
  const releaseLink = releaseNotes.getByRole("link").first();
  await expect(releaseLink).toHaveText(/\S/);
  await expect(releaseLink).toHaveAttribute(
    "href",
    /^\/changelog\/[a-z0-9-]+\/?$/
  );
  // The list items of the first release note, in one selector since a
  // locator has no nested CSS query.
  await expect(
    browser.locator("[data-blume-update] >> nth=0 >> li")
  ).not.toHaveCount(0);
  const title = await releaseLink.textContent();
  expect(title, "the release link's text").toMatch(/\S/);
  await releaseLink.click();
  await expect(screen.getByRole("heading", title ?? "")).toBeVisible();
});

test("public docs describe file uploads and card type detection", async ({
  app,
  browser,
}) => {
  const body = browser.locator("body");
  await app.open("/docs/api/");
  await expect(body).toContainText("Files can be up to 100 MB");
  await expect(body).toContainText(
    "Without cardType, POST /v1/cards detects links, quotes, and palettes"
  );

  await app.open("/docs/cli/");
  await expect(body).toContainText("teak add detects what you give it");

  await app.open("/docs/mcp/");
  await expect(body).toContainText("teak_v1_create_card");
  await expect(
    browser.locator('a[href="/docs/api#create-behavior"]').first()
  ).toBeVisible();

  await app.open("/docs/extension/");
  await expect(body).toContainText("Save Asset to Teak");
  await expect(body).toContainText("For a local file up to 100 MB");
});

for (const old of ["/docs/mac", "/docs/mobile"]) {
  test(`docs ${old} redirects permanently to the Apple apps page`, async () => {
    const response = await fetch(`${published.siteUrl}${old}`, {
      redirect: "manual",
    });
    expect(response.status).toBe(301);
    expect(
      new URL(response.headers.get("location") ?? "", published.siteUrl)
        .pathname
    ).toMatch(/^\/docs\/apple\/?$/);
  });
}

test("the Apple apps page covers iPhone, iPad and Mac", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/docs/apple/");
  await expect(screen.getByRole("heading", "Apple Apps")).toBeVisible();
  const body = browser.locator("body");
  await expect(body).toContainText(
    "Teak is one App Store app for iPhone, iPad and Mac"
  );
  await expect(body).toContainText("Keyboard shortcuts on a Mac");
  await expect(body).toContainText("Share sheet");
});

test("the API guide lists every operation, linked to its reference page", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/docs/api/");
  await expect(
    browser.locator('a[href="/reference/operations/list-cards"]').first()
  ).toHaveText("List cards");
  await expect(
    browser.locator('a[href="/reference/operations/list-api-keys"]').first()
  ).toHaveText("List API keys");
  await browser
    .locator('a[href="/reference/operations/list-api-keys"]')
    .first()
    .click();
  await expect(screen.getByRole("heading", "List API keys")).toBeVisible();
});

test("docs header keeps a signed-in visitor's Open Teak across sidebar navigation", async ({
  app,
  browser,
}) => {
  await browser.setCookies([
    { url: published.siteUrl, name: "teak_session_hint", value: "1" },
  ]);
  await app.open("/docs/workspaces");
  const openTeak = browser.locator("header a[data-signed-in-only]");
  const login = browser.locator("header a[data-signed-out-only]").first();
  await expect(openTeak).toBeVisible();
  await expect(login).toBeHidden();

  // Blume moves between docs pages client-side, swapping <html>'s attributes.
  await browser
    .locator('[aria-label="Primary"] a[href="/docs/architecture"]')
    .click();
  await expect(browser.locator("h1")).toContainText("Architecture");
  await expect(openTeak).toBeVisible();
  await expect(login).toBeHidden();
});
