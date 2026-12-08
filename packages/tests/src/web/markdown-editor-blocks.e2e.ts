import { Marked } from "marked";
import { reloadApp } from "../helpers/app";
import { blockAndRecordRequests } from "../helpers/page-hooks";
import { describe } from "../helpers/test";
import {
  COMPOSER_EDITOR,
  DIALOG_EDITOR,
  getBlockEditor,
  goToEnd,
  pasteMarkdown,
} from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: blocks and literal text", {
  trace: "on",
  video: "retain-on-failure",
}, () => {
  test("creates, saves, and reopens every supported Markdown block", async ({
    app,
    browser,
    screen,
    library,
  }) => {
    const marker = generateTestContent("Editor blocks");
    const markdown = `# ${marker}\n\n## Section\n\n### Detail\n\n**Bold** *italic* ~~strike~~ \`inline\`\n\n[Link](https://example.com)\n\n- Parent\n  - Child\n\n3. Third\n4. Fourth\n\n- [ ] Pending\n- [x] Done\n\n> Quote\n\n\`\`\`ts\nconst value = 1;\n\`\`\`\n\n---`;
    const composer = screen.getByRole("group", "Markdown content editor");
    await pasteMarkdown(browser, COMPOSER_EDITOR, markdown);
    await getBlockEditor(composer);
    await expect(
      composer.getByRole("heading", marker, { exact: false })
    ).toBeVisible();
    await expect(composer.getByRole("checkbox")).toHaveCount(2);
    await screen.getByRole("button", "Save").click();
    await expect(
      screen.getByRole("main").getByText(marker, { exact: false })
    ).toBeVisible();
    await expect
      .poll(async () =>
        (await library.client.cards.list({ include: "content" })).items.some(
          (card) => card.content?.includes(marker)
        )
      )
      .toBe(true);
    const created = (
      await library.client.cards.list({ include: "content" })
    ).items.find((card) => card.content?.includes(marker));
    if (!created) {
      throw new Error("Created note was not persisted");
    }
    library.ids.push(created.id ?? "");
    const renderer = new Marked({ gfm: true });
    expect(renderer.parse(await library.read(created.id ?? ""))).toBe(
      renderer.parse(markdown)
    );
    await reloadApp(browser);
    const dialog = await library.open(library.ids[0]!);
    await expect(
      dialog.getByRole("heading", marker, { exact: false })
    ).toBeVisible();
    await app.screenshot("supported-blocks");
  });

  test("a URL typed in the composer saves as a link to that exact URL", async ({
    screen,
    library,
  }) => {
    const run = `run=${Date.now()}`;
    const url = `https://example.com/wiki/Tectona_grandis?${run}&lang=en`;
    const composer = screen.getByRole("group", "Markdown content editor");
    await (await getBlockEditor(composer)).fill(url);
    await screen.getByRole("button", "Save").click();
    const findCreated = async () =>
      (await library.client.cards.list({ include: "content" })).items.find(
        (card) => card.content?.includes(run)
      );
    await expect.poll(async () => Boolean(await findCreated())).toBe(true);
    const created = await findCreated();
    if (!created) {
      throw new Error("Created link was not persisted");
    }
    expect(created).toMatchObject({ type: "link", url, content: url });
  });

  test("a URL pasted in the composer saves as a link", async ({
    browser,
    screen,
    library,
  }) => {
    const run = `run=${Date.now()}`;
    const url = `https://example.com/posts/teak-notes.html?${run}`;
    await pasteMarkdown(browser, COMPOSER_EDITOR, url);
    await screen.getByRole("button", "Save").click();
    const findCreated = async () =>
      (await library.client.cards.list({ include: "content" })).items.find(
        (card) => card.content?.includes(run)
      );
    await expect.poll(async () => Boolean(await findCreated())).toBe(true);
    const created = await findCreated();
    if (!created) {
      throw new Error("Created link was not persisted");
    }
    expect(created).toMatchObject({ type: "link", url, content: url });
  });

  test("opening and selecting never rewrites an unchanged note", async ({
    browser,
    library,
  }) => {
    const original = `## ${generateTestContent("Exact source")}\r\n\r\n__Bold__  \r\nNext\r\n\r\n* One\r\n* Two\r\n`;
    const id = await library.create(original);
    const stored = await library.read(id);
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    await blocks.click();
    await blocks.press("ControlOrMeta+a");
    await expect(dialog.getByText("Unsaved changes")).toHaveCount(0);
    await browser.keyboard.press("Escape");
    expect(await library.read(id)).toBe(stored);
  });

  test("edits existing Markdown and preserves untouched nested content", async ({
    browser,
    library,
  }) => {
    const original = `# ${generateTestContent("Existing")}\n\n- Parent\n  - Child\n\n\`\`\`ts\nconst code = '<script>';\n\`\`\`\n\nLast`;
    const id = await library.create(original);
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    await blocks.pressSequentially(" edited");
    await blocks.press("ControlOrMeta+Enter");
    await expect.poll(() => library.read(id)).toBe(`${original} edited`);
  });

  test("unsupported Markdown stays editable as literal text without a mode switch", async ({
    browser,
    library,
  }) => {
    const source = `---\ntitle: ${generateTestContent("Source")}\n---\n\n![Private](https://private.example/image.png)\n\n[label][ref]\n\n[ref]: https://example.com`;
    const requests = await blockAndRecordRequests(browser, /private\.example/);
    const id = await library.create(source);
    // Processing writes the card once more; under load that write can land
    // mid-edit and put the caret back at the start.
    await library.waitForProcessing([id]);
    const dialog = await library.open(id);
    const input = await getBlockEditor(dialog);
    await expect(input).toHaveText(source);
    await expect(
      browser.locator(
        '[role="dialog"] main textarea, [role="dialog"] img, [role="dialog"] script'
      )
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", /Markdown source|block editor/)
    ).toHaveCount(0);
    await goToEnd(browser, DIALOG_EDITOR);
    await input.press("Enter");
    await input.press("Enter");
    await input.pressSequentially("Edited");
    await input.press("ControlOrMeta+Enter");
    await expect.poll(() => library.read(id)).toBe(`${source}\n\nEdited`);
    expect(requests).toEqual([]);
  });

  test("literal notes preserve pasted URLs, HTML, and line breaks", async ({
    browser,
    library,
  }) => {
    const id = await library.create("---\ntitle: Literal note\n---\n\nBody");
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    await blocks.press("ControlOrMeta+a");
    await pasteMarkdown(browser, DIALOG_EDITOR, "https://example.com");
    await expect(blocks).toHaveText("https://example.com");
    await expect(blocks.getByRole("link")).toHaveCount(0);
    await goToEnd(browser, DIALOG_EDITOR);
    await blocks.press("Enter");
    const html =
      '<img src="https://private.example/image.png" onerror="alert(1)">';
    await pasteMarkdown(browser, DIALOG_EDITOR, html);
    await expect(
      browser.locator(`${DIALOG_EDITOR} img, ${DIALOG_EDITOR} script`)
    ).toHaveCount(0);
    await blocks.press("ControlOrMeta+Enter");
    await expect
      .poll(() => library.read(id))
      .toBe(`https://example.com\n${html}`);
  });

  test("aligned tables remain editable as literal Markdown without table controls", async ({
    browser,
    library,
  }) => {
    const original = "| Name | State |\n| :--- | ---: |\n| Alpha | Ready |";
    const id = await library.create(original);
    const dialog = await library.open(id);
    const editor = await getBlockEditor(dialog);
    await expect(editor).toHaveText(original);
    await expect(dialog.getByRole("table")).toHaveCount(0);
    await expect(dialog.getByRole("button", "Add row")).toHaveCount(0);
    await goToEnd(browser, DIALOG_EDITOR);
    await editor.pressSequentially(" edited");
    await expect(editor).toHaveText(`${original} edited`);
    await editor.press("ControlOrMeta+Enter");
    await expect.poll(() => library.read(id)).toBe(`${original} edited`);
    // The leave warning stays armed until the dialog's own save state
    // settles; reopening sooner aborts the navigation.
    await expect(dialog.getByText("Saved", { exact: true })).toBeVisible();
    await expect(await getBlockEditor(await library.open(id))).toHaveText(
      `${original} edited`
    );
  });
});
