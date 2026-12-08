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
  cardLimitTitle: () => string;
  currentUrl: (tabId: number) => Promise<string | undefined>;
  hold: (tabId: number) => () => void;
  /** Opens the toolbar popup; false when the browser didn't open it. */
  openPopup: () => Promise<boolean>;
  paint: (tabId: number, state: BadgeState, title?: string) => Promise<void>;
  refresh: (tab: Browser.tabs.Tab) => Promise<void>;
  save: (url: string, tabId: number) => Promise<TeakSaveResponse>;
  /** The tooltips, read when needed so they follow the language. */
  toolbar: () => ToolbarTranslator;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Saves the active tab's page from the keyboard shortcut, showing progress
 * on the toolbar icon. A second press for a page already saving waits for
 * the first save instead of starting another.
 */
export function createSaveShortcut({
  cardLimitTitle,
  currentUrl,
  hold,
  openPopup,
  paint,
  refresh,
  save,
  toolbar,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: SaveShortcutDependencies) {
  const running = new Map<string, Promise<TeakSaveResponse>>();

  const flashError = async (tab: Browser.tabs.Tab, title: string) => {
    if (tab.id === undefined) {
      return;
    }
    await paint(tab.id, "error", title);
    await wait(ERROR_BADGE_MS);
  };

  return async (tab: Browser.tabs.Tab | undefined) => {
    if (tab?.id === undefined) {
      return;
    }
    const release = hold(tab.id);
    let restore = false;
    try {
      const url = checkableUrl(tab.url);
      if (!url) {
        restore = true;
        await flashError(tab, restrictedUrlMessage(toolbar(), tab.url));
        return;
      }
      await paint(tab.id, "saving");
      let pending = running.get(url);
      if (!pending) {
        pending = save(url, tab.id).finally(() => running.delete(url));
        running.set(url, pending);
      }
      const outcome = shortcutOutcome(
        await pending,
        cardLimitTitle(),
        toolbar()
      );
      if ("openPopup" in outcome) {
        restore = true;
        // Firefox opens the popup only while a user action is handled, and
        // the save took longer than that; the icon says what to do instead.
        if (await openPopup()) {
          return;
        }
        await flashError(tab, outcome.title);
        return;
      }
      if (outcome.saved) {
        if (checkableUrl(await currentUrl(tab.id)) !== url) {
          restore = true;
          return;
        }
        await paint(tab.id, outcome.badge, outcome.title);
        return;
      }
      restore = true;
      await flashError(tab, outcome.title);
    } finally {
      release();
      if (restore) {
        await refresh({
          ...tab,
          url: (await currentUrl(tab.id)) ?? tab.url,
        });
      }
    }
  };
}
