import type { TeakTranslator } from "@teak/i18n";
import { CARD_ERROR_CODES } from "@teak/shared/constants";
import { browser } from "wxt/browser";
import type { TeakSaveResponse } from "../types/messages";

export type BadgeState = "error" | "none" | "saved" | "saving";

export type ToolbarTranslator = TeakTranslator<"extension.toolbar">;

export const BADGES: Record<
  BadgeState,
  {
    color?: string;
    text: string;
    title: "alreadySaved" | "save" | "saveFailed" | "saving";
  }
> = {
  saved: { text: "✓", color: "#15803d", title: "alreadySaved" },
  saving: { text: "…", color: "#6b7280", title: "saving" },
  error: { text: "!", color: "#dc2626", title: "saveFailed" },
  none: { text: "", title: "save" },
};

export const ERROR_BADGE_MS = 4000;

/** Paints a tab's toolbar icon. Without a `title`, the state's own tooltip
 * shows, in the account's language. */
export async function setTabBadge(
  t: ToolbarTranslator,
  tabId: number,
  state: BadgeState,
  title?: string
): Promise<void> {
  const badge = BADGES[state];
  const calls: Promise<unknown>[] = [
    browser.action.setBadgeText({ tabId, text: badge.text }),
    browser.action.setTitle({ tabId, title: title ?? t(badge.title) }),
  ];
  if (badge.color) {
    calls.push(
      browser.action.setBadgeBackgroundColor({ tabId, color: badge.color })
    );
    if (browser.action.setBadgeTextColor) {
      calls.push(browser.action.setBadgeTextColor({ tabId, color: "#ffffff" }));
    }
  }
  // A tab that closed meanwhile rejects; there is nothing left to paint.
  await Promise.all(calls).catch(() => undefined);
}

/**
 * Rewrites a tab's tooltip, and only its tooltip, in `t`'s language from the
 * badge it shows, with no API request, so a language change reaches every
 * tab. "…" and "!" carry a save's own message and clear within seconds, so
 * they are left alone.
 */
export async function repaintTitle(
  t: ToolbarTranslator,
  tabId: number,
  /** False while a save owns the tab's tooltip, such as the shortcut's. */
  free: (tabId: number) => boolean = () => true
): Promise<void> {
  const text = await browser.action
    .getBadgeText({ tabId })
    .catch(() => undefined);
  if (!free(tabId)) {
    return;
  }
  let state: BadgeState | undefined;
  if (text === BADGES.saved.text) {
    state = "saved";
  } else if (text === BADGES.none.text) {
    state = "none";
  }
  // Only the tooltip: a badge painted meanwhile must survive.
  if (state) {
    await browser.action
      .setTitle({ tabId, title: t(BADGES[state].title) })
      .catch(() => undefined);
  }
}

export type ShortcutOutcome =
  | { badge: BadgeState; saved?: true; title: string }
  | { openPopup: true; title: string };

/** The tooltip at the card limit, in the account's language. */
export const cardLimitTitle = (t: TeakTranslator<"extension.popup.status">) =>
  `${t("freeLimitReached")}\n${t("upgradeForUnlimited")}`;

export function shortcutOutcome(
  result: TeakSaveResponse,
  limitTitle: string,
  t: ToolbarTranslator
): ShortcutOutcome {
  switch (result.status) {
    case "saved":
      return { badge: "saved", saved: true, title: t("saved") };
    case "duplicate":
      return { badge: "saved", saved: true, title: t("alreadySaved") };
    case "unauthenticated":
      return { openPopup: true, title: t("signIn") };
    default:
      if (result.code === CARD_ERROR_CODES.CARD_LIMIT_REACHED) {
        return { openPopup: true, title: limitTitle };
      }
      return {
        badge: "error",
        title:
          result.code === CARD_ERROR_CODES.RATE_LIMITED
            ? t("rateLimited")
            : t("saveFailed"),
      };
  }
}
