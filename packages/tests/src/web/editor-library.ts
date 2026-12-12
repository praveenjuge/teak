import { Effect } from "effect";
import type { CreateCardInput } from "teak-sdk";
import { gotoApp } from "../helpers/app";
import { type BackendClient, backendClient } from "../helpers/backend";
import {
  type Browser,
  expect,
  type Locator,
  type Surface,
} from "../helpers/test";

/** The bulk API's most items a call. */
const BULK_LIMIT = 100;

/**
 * The test account's library behind the app's back, through `/v1` as the
 * signed-in person. Each test has its own account, so nothing is cleaned up.
 */
export class EditorLibrary {
  /** The cards this test made, first to last. */
  readonly ids: string[] = [];
  readonly client: BackendClient;
  readonly surface: Surface;

  constructor(surface: Surface, token: string) {
    this.surface = surface;
    this.client = backendClient(token);
  }

  /** Saves a text card with exactly this Markdown. */
  async create(
    content: string,
    extra: Omit<CreateCardInput, "content"> = {}
  ): Promise<string> {
    const { cardId } = await this.client.cards.create({
      cardType: "text",
      content,
      ...extra,
    });
    this.ids.push(cardId);
    return cardId;
  }

  /** Saves many cards with as few calls as the bulk API allows, in order. */
  async createMany(items: CreateCardInput[]): Promise<string[]> {
    const ids: string[] = [];
    for (let start = 0; start < items.length; start += BULK_LIMIT) {
      const batch = items.slice(start, start + BULK_LIMIT);
      const { results } = await this.client.cards.bulk("create", batch);
      for (const result of [...results].sort((a, b) => a.index - b.index)) {
        if (!("cardId" in result && result.cardId)) {
          throw new Error(`Bulk create failed: ${JSON.stringify(result)}`);
        }
        ids.push(result.cardId);
      }
    }
    this.ids.push(...ids);
    return ids;
  }

  async read(id: string): Promise<string> {
    return (await this.client.cards.get(id)).content;
  }

  async open(id: string): Promise<Locator> {
    await gotoApp(this.surface.browser, `/?card=${id}`);
    const dialog = this.surface.screen.getByRole("dialog");
    await expect(dialog.getByRole("textbox", "Markdown content")).toBeVisible();
    return dialog;
  }

  /** Waits until card processing has left these cards alone. */
  async waitForProcessing(ids: Iterable<string>): Promise<void> {
    const cardIds = [...ids];
    const isProcessing = async (id: string) => {
      const card = await this.client.cards.get(id);
      const stages = Object.values(card.processingStatus ?? {}) as (
        | { status?: string }
        | undefined
      )[];
      return stages.some(
        (stage) =>
          stage?.status === "pending" || stage?.status === "in_progress"
      );
    };
    const processing = async () =>
      (await Promise.all(cardIds.map(isProcessing))).filter(Boolean).length;
    await expect.poll(processing, { timeout: 120_000 }).toBe(0);
  }
}

export const DIALOG_EDITOR =
  '[role="dialog"] [role="textbox"][aria-label="Markdown content"]';
export const COMPOSER_EDITOR =
  'form[data-card-creation-status] [role="textbox"][aria-label="Markdown content"]';

/** The composer before it's touched: a plain stand-in for the block editor. */
const COMPOSER_STAND_IN =
  "form[data-card-creation-status] textarea[data-editor-fallback]";

/** The composer as the block editor, focusing its stand-in first if need be. */
const activateComposer = (browser: Browser) =>
  Effect.gen(function* () {
    const standIn = browser.locator(COMPOSER_STAND_IN);
    if ((yield* Effect.promise(() => standIn.count())) > 0) {
      yield* Effect.promise(() => standIn.focus());
    }
    yield* Effect.promise(() =>
      expect(browser.locator(COMPOSER_EDITOR)).toBeVisible()
    );
  });

export async function getBlockEditor(editor: Locator): Promise<Locator> {
  const textbox = editor.getByRole("textbox", "Markdown content");
  // An empty composer starts as a plain stand-in (`MarkdownStandIn`) and
  // turns into the block editor once it has the focus, as a click gives it.
  await expect(textbox).toBeVisible();
  if ((await textbox.getAttribute("contenteditable")) !== "true") {
    await textbox.focus();
  }
  await expect(textbox).toHaveAttribute("contenteditable", "true");
  return textbox;
}

/**
 * Dispatches a paste of `markdown` on the editor that `selector` names: a
 * synthetic ClipboardEvent, since a headless browser has no clipboard.
 */
export async function pasteMarkdown(
  browser: Browser,
  selector: string,
  markdown: string,
  html?: string
): Promise<void> {
  if (selector === COMPOSER_EDITOR) {
    await Effect.runPromise(activateComposer(browser));
  }
  await browser.locator(selector).focus();
  await browser.evaluate(
    ([target, text, markup]) => {
      const element = document.querySelector(target);
      if (!element) {
        throw new Error(`No element for ${target}`);
      }
      const data = new DataTransfer();
      data.setData("text/plain", text);
      if (markup) {
        data.setData("text/html", markup);
      }
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        })
      );
      return null;
    },
    [selector, markdown, html ?? ""] as [string, string, string]
  );
}

/**
 * Places the caret at the end of the editor that `selector` names, through
 * the browser selection API, without touching editor state or commands.
 * This avoids platform-specific End key differences.
 */
export async function goToEnd(
  browser: Browser,
  selector: string
): Promise<void> {
  if (selector === COMPOSER_EDITOR) {
    await Effect.runPromise(activateComposer(browser));
  }
  await browser.locator(selector).focus();
  await browser.evaluate((target: string) => {
    const element = document.querySelector(target);
    if (!element) {
      throw new Error(`No element for ${target}`);
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return null;
  }, selector);
}
