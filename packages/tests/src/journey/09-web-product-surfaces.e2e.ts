import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import { clientFor, createAccount, gotoApp, reloadApp } from "../helpers/app";
import { describe, expect, type Screen, type Surface } from "../helpers/test";
import { DIALOG_EDITOR, goToEnd } from "../web/editor-library";

const enterSearch = Effect.fnUntraced(function* (
  screen: Screen,
  query: string
) {
  const search = screen.getByRole("combobox");
  yield* Effect.promise(() => search.fill(query));
  yield* Effect.promise(() => search.press("Tab"));
});

const searchFor = Effect.fnUntraced(function* (
  { browser, screen }: Surface,
  query: string
) {
  yield* gotoApp(browser, "/");
  yield* enterSearch(screen, query);
});

const cardText = (screen: Screen, text: string | RegExp) =>
  screen.getByRole("main").getByText(text, { exact: false }).first();

const expectSearchToFilterCurrentView = Effect.fnUntraced(function* (
  screen: Screen,
  query: string,
  visibleText: string | RegExp
) {
  const target = cardText(screen, visibleText);
  const missingQuery = `zzzz-no-match-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2)}`;
  yield* Effect.promise(() => expect(target).toBeVisible({ timeout: 30_000 }));
  yield* enterSearch(screen, missingQuery);
  yield* Effect.promise(() => expect(target).not.toBeVisible());
  yield* Effect.promise(() =>
    expect(screen.getByRole("main").getByText(/nothing found/i)).toBeVisible()
  );
  yield* enterSearch(screen, query);
  yield* Effect.promise(() => expect(target).toBeVisible());
});

const searchForVisibleCard = Effect.fnUntraced(function* (
  surface: Surface,
  query: string,
  visibleText: string | RegExp
) {
  yield* gotoApp(surface.browser, "/");
  yield* expectSearchToFilterCurrentView(surface.screen, query, visibleText);
});

const clearFilters = (screen: Screen) =>
  Effect.promise(() =>
    screen
      .getByRole("button", /Clear (All|filters)/i)
      .first()
      .click()
  );

const showTrash = Effect.fnUntraced(function* ({ browser, screen }: Surface) {
  yield* gotoApp(browser, "/");
  const search = screen.getByRole("combobox");
  yield* Effect.promise(() => search.fill("trash"));
  yield* Effect.promise(() => search.press("Enter"));
  yield* Effect.promise(() =>
    expect(screen.getByPlaceholder("Search Trash")).toBeVisible()
  );
  yield* Effect.promise(() =>
    expect(screen.getByRole("link", "Trash")).toHaveAttribute(
      "aria-current",
      "page"
    )
  );
});

const markerFor = (scope: string) =>
  `e2e-surface-${scope}-${Date.now().toString(36)}`;

let apiKey = "";

const surfaceContext = () => {
  expect(apiKey, "web-surfaces API key").toMatch(/^teakapi_/);
  return { api: clientFor(apiKey), apiKey };
};

describe("web product surfaces", { serial: true }, () => {
  effectTest(
    "web editor, deep links, and link metadata stay usable",
    {
      timeout: 300_000,
    },
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const surface = { browser, screen };
        apiKey = (yield* createAccount(surface, "web-surfaces")).apiKey ?? "";
        const { api } = surfaceContext();
        const marker = markerFor("editor");
        const initialMarkdown = `# ${marker} updated

- [ ] clickable task
- [x] finished task

[Teak docs](https://teakvault.com/docs)

https://example.com/editor

~~already struck~~

- [x] completed seed`;
        const created = yield* Effect.promise(() =>
          api.cards.create({
            content: initialMarkdown,
            cardType: "text",
            source: "e2e",
          })
        );
        yield* gotoApp(browser, `/?card=${created.cardId}`);
        const dialog = screen.getByRole("dialog");
        const editor = dialog.getByRole("textbox", "Markdown content", {
          exact: false,
        });
        yield* Effect.promise(() =>
          expect(
            dialog.getByRole("heading", `${marker} updated`, { exact: false })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          dialog.getByRole("checkbox").first().check()
        );
        for (const checkbox of yield* Effect.promise(() =>
          dialog.getByRole("checkbox").all()
        )) {
          yield* Effect.promise(() => expect(checkbox).toBeChecked());
        }
        yield* goToEnd(browser, DIALOG_EDITOR);
        yield* Effect.promise(() => editor.press("Enter"));
        yield* Effect.promise(() => editor.pressSequentially("continued task"));
        yield* Effect.promise(() => editor.press("Enter"));
        yield* Effect.promise(() => editor.press("Enter"));
        yield* Effect.promise(() => editor.pressSequentially("toolbar strike"));
        for (const _character of "strike") {
          yield* Effect.promise(() => editor.press("Shift+ArrowLeft"));
        }
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Strikethrough", { exact: false }).click()
        );
        yield* Effect.promise(() =>
          expect(browser.locator(`${DIALOG_EDITOR} s`)).toHaveCount(2)
        );
        const documentLink = dialog.getByRole("link", "Teak docs");
        yield* Effect.promise(() =>
          expect(documentLink).toHaveAttribute(
            "href",
            "https://teakvault.com/docs"
          )
        );
        yield* Effect.promise(() => documentLink.dblclick());
        yield* Effect.promise(() =>
          browser.evaluate(
            () =>
              new Promise<null>((resolve) =>
                requestAnimationFrame(() => resolve(null))
              )
          )
        );
        yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+k"));
        const url = dialog.getByRole("textbox", "Link URL", { exact: false });
        yield* Effect.promise(() =>
          expect(url).toHaveValue("https://teakvault.com/docs")
        );
        yield* Effect.promise(() => url.fill("https://example.com/edited"));
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Apply").click()
        );
        yield* Effect.promise(() =>
          expect(documentLink).toHaveAttribute(
            "href",
            "https://example.com/edited"
          )
        );
        yield* Effect.promise(() => editor.press("ControlOrMeta+Enter"));
        yield* Effect.promise(() => expect(editor).toContainText("updated"));
        yield* Effect.promise(() =>
          expect(browser).toHaveURL(/[?&]card=[^&]+/)
        );
        const deepLink = yield* Effect.promise(() => browser.url());
        const cardId = new URL(deepLink).searchParams.get("card") ?? "";
        expect(cardId).toBeTruthy();
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              runSpec(
                Effect.promise(() => api.cards.get(cardId)).pipe(
                  Effect.map((value) => value.content)
                )
              )
            )
            .toContain("- [x] clickable task")
        );
        const saved = (yield* Effect.promise(() => api.cards.get(cardId)))
          .content;
        expect(saved).toContain("[Teak docs](https://example.com/edited)");
        expect(saved).toContain("- [ ] continued task");
        expect(saved).toContain("toolbar ~~strike~~");
        expect(saved).toContain("https://example.com/editor");
        yield* reloadApp(browser);
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen
              .getByRole("dialog")
              .getByRole("textbox", "Markdown content", { exact: false })
          ).toContainText("updated")
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).not.toBeVisible()
        );
        yield* Effect.promise(() => browser.goto(deepLink));
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toBeVisible()
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        const searchResponse = yield* apiFetch(
          `/v1/cards?include=content&q=${encodeURIComponent(marker)}`,
          apiKey
        );
        const searchPayload = (yield* Effect.promise(() =>
          searchResponse.json()
        )) as {
          items?: Array<{ content?: string }>;
        };
        expect(
          searchPayload.items?.filter((card) => card.content?.includes(marker))
        ).toHaveLength(1);

        const link = yield* Effect.promise(() =>
          api.cards.create({
            content: `${marker} link`,
            source: "e2e",
            url: "https://example.com",
          })
        );
        yield* searchForVisibleCard(surface, marker, /^example\.com$/);
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.gen(function* () {
                    const card = yield* Effect.promise(() =>
                      api.cards.get(link.cardId)
                    );
                    const processing = card.processingStatus as {
                      metadata?: { status?: string };
                    } | null;
                    return processing?.metadata?.status;
                  })
                ),
              // Under the API key's 120 requests a minute, which the next test
              // in this describe also spends.
              { timeout: 180_000, interval: 1000 }
            )
            .toBe("completed")
        );
      })
  );

  effectTest(
    "web bulk actions, restore, and empty states stay coherent",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const surface = { browser, screen };
        const { api } = surfaceContext();
        const marker = markerFor("bulk");
        yield* Effect.promise(() =>
          api.cards.create({
            content: `${marker} bulk-a`,
            source: "e2e",
          })
        );
        yield* Effect.promise(() =>
          api.cards.create({
            content: `${marker} bulk-b`,
            source: "e2e",
          })
        );
        yield* searchForVisibleCard(
          surface,
          `${marker} bulk`,
          `${marker} bulk-a`
        );
        yield* Effect.promise(() =>
          screen.getByText(`${marker} bulk-a`, { exact: false }).secondaryTap()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Select", { exact: false }).click()
        );
        yield* Effect.promise(() =>
          screen.getByText(`${marker} bulk-b`, { exact: false }).click()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByText("2 cards selected", { exact: false })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          screen.getByRole("button", "More actions").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Move to Trash").click()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Moved 2 cards to Trash", { exact: false })
          ).toBeVisible({
            timeout: 30_000,
          })
        );

        yield* Effect.promise(() =>
          api.cards.create({
            content: `${marker} restore-me`,
            source: "e2e",
          })
        );
        yield* searchForVisibleCard(
          surface,
          `${marker} restore-me`,
          `${marker} restore-me`
        );
        yield* Effect.promise(() =>
          screen.getByText(`${marker} restore-me`, { exact: false }).click()
        );
        const dialog = screen.getByRole("dialog");
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Favorite").click()
        );
        const tagInput = dialog.getByRole("textbox", "Add a tag");
        yield* Effect.promise(() => tagInput.fill(`${marker}-tag`));
        yield* Effect.promise(() => tagInput.press("Enter"));
        yield* Effect.promise(() =>
          expect(
            dialog.getByRole("button", `Remove tag ${marker}-tag`)
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          dialog.getByRole("button", "More actions").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Move to Trash").click()
        );
        yield* Effect.promise(() => expect(dialog).not.toBeVisible());
        yield* showTrash(surface);
        yield* Effect.promise(() =>
          screen.getByText(`${marker} restore-me`, { exact: false }).click()
        );
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Restore").click()
        );
        yield* Effect.promise(() => expect(dialog).not.toBeVisible());
        yield* searchForVisibleCard(
          surface,
          `${marker} restore-me`,
          `${marker} restore-me`
        );

        yield* Effect.promise(() =>
          screen.getByText(`${marker} restore-me`, { exact: false }).click()
        );
        yield* Effect.promise(() =>
          screen
            .getByRole("dialog")
            .getByRole("button", `${marker}-tag`)
            .click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).not.toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("button", `Remove tag ${marker}-tag`)
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} restore-me`)).toBeVisible()
        );
        yield* enterSearch(screen, "zzzz-no-match-tag-empty");
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("button", `Remove tag ${marker}-tag`)
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} restore-me`)).not.toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("main").getByText(/nothing found/i)
          ).toBeVisible()
        );
        yield* clearFilters(screen);

        yield* searchFor(surface, "zzzz-no-match-results");
        yield* Effect.promise(() =>
          expect(screen.getByText(/nothing found/i)).toBeVisible()
        );
        yield* clearFilters(screen);
        yield* Effect.promise(() =>
          expect(screen.getByPlaceholder("Search everything")).toHaveValue("")
        );
        yield* showTrash(surface);
        yield* expectSearchToFilterCurrentView(
          screen,
          `${marker} bulk-a`,
          `${marker} bulk-a`
        );
        yield* enterSearch(screen, "zzzz-no-match-trash-empty");
        yield* Effect.promise(() =>
          expect(screen.getByText(/nothing found/i)).toBeVisible()
        );
        yield* clearFilters(screen);
      })
  );
});
