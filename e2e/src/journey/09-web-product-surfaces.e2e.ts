import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import {
  clientFor,
  createAccount,
  gotoApp,
  noteEditor,
  reloadApp,
} from "../helpers/app";
import { markerFor, searchForVisibleCard } from "../helpers/library-search";
import { expect } from "../helpers/test";
import { editNote, goToEnd, NOTE_EDITOR } from "../web/editor-library";

effectTest(
  "web editor, deep links, and saved links stay usable",
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const surface = { browser, screen };
      const { apiKey = "" } = yield* createAccount(surface, "web-editor");
      const api = clientFor(apiKey);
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
      yield* Effect.promise(() =>
        expect(
          dialog.getByRole("heading", `${marker} updated`, { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() => dialog.getByRole("checkbox").first().check());
      for (const checkbox of yield* Effect.promise(() =>
        dialog.getByRole("checkbox").all()
      )) {
        yield* Effect.promise(() => expect(checkbox).toBeChecked());
      }
      const window = yield* editNote(browser, dialog);
      const editor = noteEditor(browser);
      yield* goToEnd(browser, NOTE_EDITOR);
      yield* Effect.promise(() => editor.press("Enter"));
      yield* Effect.promise(() => editor.pressSequentially("continued task"));
      yield* Effect.promise(() => editor.press("Enter"));
      yield* Effect.promise(() => editor.press("Enter"));
      yield* Effect.promise(() => editor.pressSequentially("toolbar strike"));
      for (const _character of "strike") {
        yield* Effect.promise(() => editor.press("Shift+ArrowLeft"));
      }
      yield* Effect.promise(() =>
        window.getByRole("button", "Strikethrough", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(browser.locator(`${NOTE_EDITOR} s`)).toHaveCount(2)
      );
      const documentLink = window.getByRole("link", "Teak docs");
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
      const url = window.getByRole("textbox", "Link URL", { exact: false });
      yield* Effect.promise(() =>
        expect(url).toHaveValue("https://teakvault.com/docs")
      );
      yield* Effect.promise(() => url.fill("https://example.com/edited"));
      yield* Effect.promise(() => window.getByRole("button", "Apply").click());
      yield* Effect.promise(() =>
        expect(documentLink).toHaveAttribute(
          "href",
          "https://example.com/edited"
        )
      );
      yield* Effect.promise(() => editor.press("ControlOrMeta+Enter"));
      yield* Effect.promise(() => expect(window).toHaveCount(0));
      yield* Effect.promise(() => expect(browser).toHaveURL(/[?&]card=[^&]+/));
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
      // Until the page knows it's saved, it asks before a reload.
      yield* Effect.promise(() =>
        expect(screen.getByText("Saving…")).toHaveCount(0)
      );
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
      yield* gotoApp(browser, `/?card=${cardId}`);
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
        items?: { content?: string }[];
      };
      expect(
        searchPayload.items?.filter((card) => card.content?.includes(marker))
      ).toHaveLength(1);

      yield* Effect.promise(() =>
        api.cards.create({
          content: `${marker} link`,
          source: "e2e",
          url: "https://example.com",
        })
      );
      yield* searchForVisibleCard(surface, marker, /^example\.com$/);
    })
);
