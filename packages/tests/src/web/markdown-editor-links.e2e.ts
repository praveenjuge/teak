import { blockAndRecordRequests } from "../helpers/page-hooks";
import { describe } from "../helpers/test";
import { DIALOG_EDITOR, getBlockEditor, pasteMarkdown } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: links, paste and themes", {
  trace: "on",
  video: "retain-on-failure",
}, () => {
  test("pasted HTML and unsafe links remain inert", async ({
    browser,
    library,
  }) => {
    const id = await library.create(generateTestContent("Safe paste"));
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    const requests = await blockAndRecordRequests(browser, /private\.example/);
    const unsafe =
      '<img src="https://private.example/image.png" onerror="window.__editorInjected=true">[link](javascript:alert(1))';
    await pasteMarkdown(browser, DIALOG_EDITOR, unsafe, unsafe);
    await expect(blocks).toContainText(unsafe);
    await expect(
      browser.locator(
        `${DIALOG_EDITOR} img, ${DIALOG_EDITOR} script, ${DIALOG_EDITOR} a[href^='javascript:']`
      )
    ).toHaveCount(0);
    expect(await browser.evaluate(() => "__editorInjected" in window)).toBe(
      false
    );
    expect(requests).toEqual([]);
  });

  test("formatting controls work in dark mode at a narrow width", async ({
    app,
    browser,
    screen,
    library,
  }) => {
    await browser.setViewport({ width: 390, height: 844 });
    const id = await library.create(generateTestContent("Formatting"));
    const dialog = await library.open(id);
    await browser.evaluate(() => {
      document.documentElement.classList.add("dark");
      return null;
    });
    const blocks = await getBlockEditor(dialog);
    await blocks.press("ControlOrMeta+a");
    await screen.getByRole("button", "Bold").click();
    await expect(browser.locator(`${DIALOG_EDITOR} strong`)).toBeVisible();
    await blocks.press("ControlOrMeta+Enter");
    await expect.poll(() => library.read(id)).toMatch(/^\*\*.*\*\*$/);
    expect(
      await browser.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true);
    await app.screenshot("narrow-dark-editor");
  });

  test("keyboard link editing validates URLs and preserves modal focus", async ({
    library,
  }) => {
    const id = await library.create("Link text");
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    await blocks.press("ControlOrMeta+a");
    await blocks.press("ControlOrMeta+k");
    const input = dialog.getByRole("textbox", "Link URL", { exact: false });
    await expect(input).toBeFocused();
    await input.fill("javascript:alert(1)");
    await input.press("Enter");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await input.fill("https://example.com");
    await input.press("Enter");
    await expect(
      blocks.getByRole("link", "Link text", { exact: false })
    ).toHaveAttribute("href", "https://example.com");
    await blocks.press("ControlOrMeta+Enter");
    await expect
      .poll(() => library.read(id))
      .toBe("[Link text](https://example.com)");
  });

  test("link editing keeps the original selection when the selection changes", async ({
    browser,
    library,
  }) => {
    const original = "First\n\nMiddle\n\nAnother passage\n\nSecond";
    const id = await library.create(original);
    const dialog = await library.open(id);
    const editor = await getBlockEditor(dialog);
    const selectParagraph = (which: "first" | "last") =>
      browser.evaluate(
        ([selector, position]) => {
          const paragraphs = document.querySelectorAll(selector);
          const element =
            paragraphs[position === "first" ? 0 : paragraphs.length - 1];
          if (!element) {
            throw new Error(`No element for ${selector}`);
          }
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          if (position === "last") {
            (
              element.closest('[contenteditable="true"]') as HTMLElement
            ).focus();
          }
          return null;
        },
        [`${DIALOG_EDITOR} p`, which] as [string, string]
      );
    await selectParagraph("first");
    await editor.press("ControlOrMeta+k");
    const input = dialog.getByRole("textbox", "Link URL", { exact: false });
    await input.fill("https://example.com");
    await selectParagraph("last");
    await dialog.getByRole("button", "Apply").click();
    await expect(editor.getByRole("link", "First")).toHaveAttribute(
      "href",
      "https://example.com"
    );
    await expect(editor.getByRole("link", "Second")).toHaveCount(0);
    await editor.press("ControlOrMeta+Enter");
    await expect
      .poll(() => library.read(id))
      .toBe(original.replace("First", "[First](https://example.com)"));
  });
});
