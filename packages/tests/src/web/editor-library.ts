import { Effect } from "effect";
import type { CreateCardInput } from "teak-sdk";
import { makeTeakClient, type TeakEffectClient } from "teak-sdk/effect";
import { until } from "../effect/waits";
import { gotoAppEffect } from "../helpers/app";
import {
  type BackendClient,
  backendClient,
  backendOptions,
} from "../helpers/backend";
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
 * signed-in person. The fixture cleans up the cards it tracked.
 */
export class EditorLibrary {
  /** The cards this test made, first to last. */
  readonly ids: string[] = [];
  readonly client: BackendClient;
  private readonly cards: TeakEffectClient["cards"];
  readonly surface: Surface;

  constructor(surface: Surface, token: string) {
    this.surface = surface;
    this.client = backendClient(token);
    this.cards = makeTeakClient(backendOptions(token)).cards;
  }

  /** Saves a text card with exactly this Markdown. */
  create(
    content: string,
    extra: Omit<CreateCardInput, "content"> = {}
  ): Promise<string> {
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        const { cardId } = yield* this.cards.create({
          cardType: "text",
          content,
          ...extra,
        });
        this.ids.push(cardId);
        return cardId;
      })
    );
  }

  /** Saves many cards with as few calls as the bulk API allows, in order. */
  createMany(items: CreateCardInput[]): Promise<string[]> {
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        const ids: string[] = [];
        for (let start = 0; start < items.length; start += BULK_LIMIT) {
          const batch = items.slice(start, start + BULK_LIMIT);
          const { results } = yield* this.cards.bulk("create", batch);
          for (const result of [...results].sort((a, b) => a.index - b.index)) {
            if (!("cardId" in result && result.cardId)) {
              throw new Error(`Bulk create failed: ${JSON.stringify(result)}`);
            }
            ids.push(result.cardId);
            this.ids.push(result.cardId);
          }
        }

        return ids;
      })
    );
  }

  read(id: string): Promise<string> {
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        return (yield* this.cards.get(id)).content;
      })
    );
  }

  open(id: string): Promise<Locator> {
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        yield* gotoAppEffect(this.surface.browser, `/?card=${id}`);
        const dialog = this.surface.screen.getByRole("dialog");
        yield* Effect.promise(() =>
          expect(dialog.getByRole("textbox", "Markdown content")).toBeVisible()
        );
        return dialog;
      })
    );
  }

  /** Waits until card processing has left these cards alone. */
  waitForProcessing(ids: Iterable<string>): Promise<void> {
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        const cardIds = [...ids];
        const cards = this.cards;
        const isProcessing = Effect.fnUntraced(function* (id: string) {
          const card = yield* cards.get(id);
          const stages = Object.values(card.processingStatus ?? {}) as (
            | { status?: string }
            | undefined
          )[];
          return stages.some(
            (stage) =>
              stage?.status === "pending" || stage?.status === "in_progress"
          );
        });
        const processing = Effect.forEach(cardIds, isProcessing, {
          concurrency: 4,
        });
        yield* until(
          "card processing",
          processing,
          (states) => !states.some(Boolean),
          { timeout: "120 seconds" }
        );
      })
    );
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

export function getBlockEditor(editor: Locator): Promise<Locator> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const textbox = editor.getByRole("textbox", "Markdown content");
      // An empty composer starts as a plain stand-in (`MarkdownStandIn`) and
      // turns into the block editor once it has the focus, as a click gives it.
      yield* Effect.promise(() => expect(textbox).toBeVisible());
      if (
        (yield* Effect.promise(() =>
          textbox.getAttribute("contenteditable")
        )) !== "true"
      ) {
        yield* Effect.promise(() => textbox.focus());
      }
      yield* Effect.promise(() =>
        expect(textbox).toHaveAttribute("contenteditable", "true")
      );
      return textbox;
    })
  );
}

/**
 * Dispatches a paste of `markdown` on the editor that `selector` names: a
 * synthetic ClipboardEvent, since a headless browser has no clipboard.
 */
export function pasteMarkdown(
  browser: Browser,
  selector: string,
  markdown: string,
  html?: string
): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      if (selector === COMPOSER_EDITOR) {
        yield* activateComposer(browser);
      }
      yield* Effect.promise(() => browser.locator(selector).focus());
      yield* Effect.promise(() =>
        browser.evaluate(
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
        )
      );
    })
  );
}

/**
 * Places the caret at the end of the editor that `selector` names, through
 * the browser selection API, without touching editor state or commands.
 * This avoids platform-specific End key differences.
 */
export function goToEnd(browser: Browser, selector: string): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      if (selector === COMPOSER_EDITOR) {
        yield* activateComposer(browser);
      }
      yield* Effect.promise(() => browser.locator(selector).focus());
      yield* Effect.promise(() =>
        browser.evaluate((target: string) => {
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
        }, selector)
      );
    })
  );
}
