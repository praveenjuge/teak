import type { WebRoute } from "@e2e-dev/web";
import { Effect } from "effect";
import { appPath, reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { DIALOG_EDITOR, getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const RESPONSIVE_KEYSTROKE_TIMEOUT_MS = 30_000;

describe("Markdown editor: drafts and saving", {
  trace: "on",
  video: "retain-on-failure",
}, () => {
  test("fullscreen transitions preserve drafts without saving", async ({
    browser,
    screen,
    library,
  }) => {
    const marker = generateTestContent("Fullscreen draft");
    const composer = screen.getByRole("group", "Markdown content editor");
    const count = async () =>
      (await library.client.cards.list({})).items.length;
    const before = await count();
    const blocks = await getBlockEditor(composer);
    await blocks.fill(marker);
    await blocks.press("ControlOrMeta+e");
    const dialog = screen.getByRole("dialog");
    const fullscreen = await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    await fullscreen.pressSequentially(" continued");
    await dialog.getByRole("button", "Close").click();
    await expect(dialog).toBeHidden();
    await expect(await getBlockEditor(composer)).toHaveText(
      `${marker} continued`
    );
    expect(await count()).toBe(before);
  });

  const slowScripts = (delay: number) => (route: WebRoute) =>
    Effect.runPromise(
      Effect.sleep(delay).pipe(
        Effect.andThen(Effect.tryPromise(() => route.continue())),
        // The page left before its script came.
        Effect.ignore
      )
    );

  test("text typed before a slow page is live joins the stored draft", async ({
    browser,
    library: _signedIn,
    screen,
  }) => {
    const composer = screen.getByRole("group", "Markdown content editor");
    await (await getBlockEditor(composer)).fill("kept from before");
    await browser.route(/\/assets\/[^?]+\.js/, slowScripts(1500));
    await browser.goto("about:blank");
    const loaded = browser.goto(appPath("/"));
    await browser.locator("[data-editor-fallback]").click();
    // Done typing well before any script arrives.
    await browser.keyboard.type("typed early");
    await loaded;
    const both = /^kept from before\s*typed early$/;
    await expect(await getBlockEditor(composer)).toHaveText(both);

    await browser.unroute(/\/assets\/[^?]+\.js/);
    await reloadApp(browser);
    await expect(await getBlockEditor(composer)).toHaveText(both);
  });

  for (const delay of [100, 900]) {
    test(`typing while the page loads stays in the composer (scripts ${delay} ms late)`, async ({
      browser,
      library,
      screen,
    }) => {
      await library.create(generateTestContent("Already here"));
      await browser.route(/\/assets\/[^?]+\.js/, slowScripts(delay));
      const loaded = browser.goto(appPath("/"));
      // Drawn by the server, so it takes keys before any script has run.
      await browser.locator("[data-editor-fallback]").click();
      // Long enough to still be typing when the page takes over.
      const text = new Array(5)
        .fill("each of these keys is a shortcut anywhere else on the page")
        .join(", ");
      for (const character of text) {
        await browser.keyboard.type(character);
      }
      await loaded;
      const more = text.replaceAll("these", "those");
      const composer = screen.getByRole("group", "Markdown content editor");
      const editor = await getBlockEditor(composer);
      await expect(editor).toHaveText(text);
      await expect(editor).toBeFocused();
      expect(new URL(await browser.url()).search).toBe("");

      // Again, now that the browser holds a draft the server knows nothing of.
      await browser.goto("about:blank");
      const reloaded = browser.goto(appPath("/"));
      await browser
        .locator(
          "[data-new-note-composer] :is(textarea, [contenteditable=true])"
        )
        .click();
      for (const character of more) {
        await browser.keyboard.type(character);
      }
      await reloaded;
      // The draft may be back before the click, which then lands inside it:
      // wherever that is, every key is there, in one piece.
      const around = async () => {
        const written = (await editor.textContent()) ?? "";
        return written.includes(more)
          ? written.replace(more, "").trim()
          : `Not in one piece: ${written}`;
      };
      await expect.poll(around).toBe(text);
      await expect(editor).toBeFocused();
      expect(new URL(await browser.url()).search).toBe("");

      await browser.unroute(/\/assets\/[^?]+\.js/);
      await reloadApp(browser);
      await getBlockEditor(composer);
      await expect.poll(around).toBe(text);
    });
  }

  test("closing a card preserves the existing save-on-close behavior", async ({
    browser,
    library,
  }) => {
    const original = generateTestContent("Cancel");
    const id = await library.create(original);
    const dialog = await library.open(id);
    await (await getBlockEditor(dialog)).fill(`${original} edited`);
    await browser.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect.poll(() => library.read(id)).toBe(`${original} edited`);
    await expect(
      (await library.open(id)).getByRole("textbox", "Markdown content", {
        exact: false,
      })
    ).toHaveText(`${original} edited`);
  });

  test("text typed right before Escape is saved as the card closes", async ({
    browser,
    library,
  }) => {
    const original = generateTestContent("Quick close");
    const id = await library.create(original);
    const dialog = await library.open(id);
    await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    // Escape in the same task as the edit, faster than any two calls from here.
    await browser.evaluate(() => {
      document.execCommand("insertText", false, " last");
      queueMicrotask(() =>
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: "Escape",
          })
        )
      );
      return null;
    });
    await expect(dialog).toBeHidden();
    await expect.poll(() => library.read(id)).toBe(`${original} last`);
  });

  test("rejects oversized ASCII and Unicode edits without losing the draft", async ({
    screen,
    webAccount: _signedIn,
  }) => {
    const composer = screen.getByRole("group", "Markdown content editor");
    const input = await getBlockEditor(composer);
    for (const valid of ["a".repeat(512 * 1024), "é".repeat(256 * 1024)]) {
      await input.fill(valid);
      await expect(input).toHaveText(valid);
      await input.press("End");
      await input.pressSequentially("x", {
        timeout: RESPONSIVE_KEYSTROKE_TIMEOUT_MS,
      });
      await expect(input).toHaveText(valid);
      await expect(
        screen
          .getByText("Notes can be up to 512 KiB of UTF-8 text", {
            exact: false,
          })
          .first()
      ).toBeVisible();
    }
  });

  test("accepts typing up to exactly the UTF-8 limit", async ({
    screen,
    webAccount: _signedIn,
  }) => {
    const composer = screen.getByRole("group", "Markdown content editor");
    const input = await getBlockEditor(composer);
    const draft = `${"é".repeat(256 * 1024 - 1)}a`;
    await input.fill(draft);
    await expect(input).toHaveText(draft);
    await input.press("End");
    await input.pressSequentially("x");
    await expect(input).toHaveText(`${draft}x`);
  });

  test("a failed save keeps the draft and can be retried", async ({
    browser,
    library,
  }) => {
    const original = generateTestContent("Retry");
    const id = await library.create(original);
    let failed = false;
    // The dialog saves its text with `PATCH /v1/cards/:cardId`.
    await browser.route(/\/v1\/cards\/[^/?]+$/, async (route) => {
      if (failed || route.request.method !== "PATCH") {
        await route.fallback();
        return;
      }
      failed = true;
      await route.fulfill({
        status: 500,
        json: { code: "INTERNAL_ERROR", error: "Editor test save failure" },
      });
    });
    await reloadApp(browser);
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    await blocks.fill(`${original} edited`);
    await expect.poll(() => failed).toBe(true);
    await expect(dialog.getByText("Couldn't save")).toBeVisible();
    expect(await library.read(id)).toBe(original);
    await expect(blocks).toHaveText(`${original} edited`);
    await blocks.press("ControlOrMeta+Enter");
    await expect.poll(() => library.read(id)).toBe(`${original} edited`);
  });

  test("typing keeps its place when the note changes elsewhere", async ({
    browser,
    library,
  }) => {
    const first = generateTestContent("Caret");
    const original = `${first}\n\nSecond`;
    const id = await library.create(original);
    const dialog = await library.open(id);
    const editor = await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    await editor.pressSequentially(" line");
    await expect.poll(() => library.read(id)).toBe(`${original} line`);
    // End scrolls the page on macOS. Set the same caret on every platform.
    await goToEnd(browser, `${DIALOG_EDITOR} > p:first-child`);
    await library.client.cards.update(id, {
      content: `${original} line, changed elsewhere`,
    });
    await expect(editor).toContainText("changed elsewhere");
    await editor.pressSequentially(" typed");
    await expect
      .poll(() => library.read(id))
      .toBe(`${first} typed\n\nSecond line, changed elsewhere`);
  });

  test("angle brackets and ampersands save as typed", async ({
    browser,
    library,
  }) => {
    const original = generateTestContent("Brackets");
    const id = await library.create(original);
    const dialog = await library.open(id);
    const editor = await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    await editor.pressSequentially(" a > b & c < d");
    await expect.poll(() => library.read(id)).toBe(`${original} a > b & c < d`);
    await editor.press("Enter");
    await editor.pressSequentially("> ");
    await editor.press("ControlOrMeta+z");
    await editor.pressSequentially("quote");
    await expect
      .poll(() => library.read(id))
      .toBe(`${original} a > b & c < d\n\n\\> quote`);
    // A note saved by an older version, with entities, opens as text.
    const old = await library.create("&gt; old quote");
    await expect(
      (await library.open(old)).getByRole("textbox", "Markdown content")
    ).toHaveText("> old quote");
  });

  test("trailing blank lines reach the saved draft", async ({
    browser,
    library,
  }) => {
    const original = generateTestContent("Blank line");
    const id = await library.create(original);
    const dialog = await library.open(id);
    const editor = await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    await editor.press("Enter");
    await editor.press("ControlOrMeta+Enter");
    await expect.poll(() => library.read(id)).toBe(`${original}\n\n`);
  });

  test("a failed save puts the draft back in the composer", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    const marker = generateTestContent("Failed save restore");
    let held: (() => void) | undefined;
    let refused = false;
    // The composer saves with `POST /v1/cards`.
    await browser.route(/\/v1\/cards$/, async (route) => {
      if (route.request.method !== "POST") {
        await route.fallback();
        return;
      }
      await new Promise<void>((resolve) => {
        held = resolve;
      });
      refused = true;
      await route.fulfill({
        status: 409,
        json: {
          code: "CARD_LIMIT_REACHED",
          error: "Editor test card limit",
        },
      });
    });
    await browser.route(
      /\/app\/auth\/getCardCreationStatus$/,
      async (route) => {
        if (refused) {
          await route.fulfill({
            json: { canCreateCard: false, hasPremium: false },
          });
          return;
        }
        await route.fallback();
      }
    );
    await reloadApp(browser);
    const composer = screen.getByRole("group", "Markdown content editor");
    const editor = await getBlockEditor(composer);
    await editor.fill(marker);
    await screen.getByRole("button", "Save").click();
    await expect
      .poll(() => held !== undefined, { message: "Hold the card save" })
      .toBe(true);
    await expect(editor).toHaveText("");
    held?.();
    await expect(editor).toHaveText(marker);
  });
});
