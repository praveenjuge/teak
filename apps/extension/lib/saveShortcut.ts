import { Effect, Fiber } from "effect";
import type { Browser } from "wxt/browser";
import type { TeakSaveResponse } from "../types/messages";
import { restrictedUrlMessage } from "./restrictedUrl";
import { checkableUrl } from "./savedPageCheck";
import {
  type BadgeState,
  ERROR_BADGE_MS,
  shortcutOutcome,
  type ToolbarTranslator,
} from "./toolbarBadge";

export const SAVE_PAGE_COMMAND = "save-page";

export interface SaveShortcutDependencies {
  /** The card-limit tooltip, read when needed so it follows the language. */
  cardLimitTitle: Effect.Effect<string>;
  currentUrl: (tabId: number) => Effect.Effect<string | undefined>;
  hold: (tabId: number) => () => void;
  /** Opens the toolbar popup; false when the browser didn't open it. */
  openPopup: Effect.Effect<boolean>;
  paint: (
    tabId: number,
    state: BadgeState,
    title?: string
  ) => Effect.Effect<void>;
  refresh: (tab: Browser.tabs.Tab) => Effect.Effect<void>;
  save: (url: string, tabId: number) => Effect.Effect<TeakSaveResponse>;
  /** The tooltips, read when needed so they follow the language. */
  toolbar: Effect.Effect<ToolbarTranslator>;
}

/**
 * Saves the active tab's page from the keyboard shortcut, showing progress
 * on the toolbar icon. A second press for a page already saving waits for
 * the first save instead of starting another.
 */
export const makeSaveShortcut = ({
  cardLimitTitle,
  currentUrl,
  hold,
  openPopup,
  paint,
  refresh,
  save,
  toolbar,
}: SaveShortcutDependencies) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const running = new Map<string, Fiber.Fiber<TeakSaveResponse>>();

    const flashError = (tabId: number, title: string) =>
      Effect.andThen(
        paint(tabId, "error", title),
        Effect.sleep(ERROR_BADGE_MS)
      );

    const saveOnce = (url: string, tabId: number) =>
      Effect.gen(function* () {
        const pending = running.get(url);
        if (pending) {
          return yield* Fiber.join(pending);
        }
        const fiber = yield* save(url, tabId).pipe(
          Effect.ensuring(Effect.sync(() => running.delete(url))),
          Effect.forkIn(scope)
        );
        running.set(url, fiber);
        return yield* Fiber.join(fiber);
      });

    /** What the shortcut did: whether the tab's badge needs a fresh check. */
    const run = (tab: Browser.tabs.Tab & { id: number }) =>
      Effect.gen(function* () {
        const url = checkableUrl(tab.url);
        if (!url) {
          yield* flashError(
            tab.id,
            restrictedUrlMessage(yield* toolbar, tab.url)
          );
          return true;
        }
        yield* paint(tab.id, "saving");
        const outcome = shortcutOutcome(
          yield* saveOnce(url, tab.id),
          yield* cardLimitTitle,
          yield* toolbar
        );
        if ("openPopup" in outcome) {
          // Firefox opens the popup only while a user action is handled, and
          // the save took longer than that; the icon says what to do instead.
          if (!(yield* openPopup)) {
            yield* flashError(tab.id, outcome.title);
          }
          return true;
        }
        if (outcome.saved) {
          if (checkableUrl(yield* currentUrl(tab.id)) !== url) {
            return true;
          }
          yield* paint(tab.id, outcome.badge, outcome.title);
          return false;
        }
        yield* flashError(tab.id, outcome.title);
        return true;
      });

    return (tab: Browser.tabs.Tab | undefined): Effect.Effect<void> => {
      if (tab?.id === undefined) {
        return Effect.void;
      }
      const target = { ...tab, id: tab.id };
      return Effect.acquireUseRelease(
        Effect.sync(() => hold(target.id)),
        () => run(target),
        (release, exit) =>
          Effect.gen(function* () {
            release();
            if (exit._tag === "Success" && !exit.value) {
              return;
            }
            yield* refresh({
              ...target,
              url: (yield* currentUrl(target.id)) ?? target.url,
            });
          })
      );
    };
  });
