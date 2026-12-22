import {
  englishMessages,
  type PartialMessages,
  type UiLocale,
} from "@teak/i18n";
import type { AppStore } from "./appStore/store";
import { localeAtom } from "./localeAtom";
import { NO_SESSION, sessionAtom } from "./sessionAtom";
import { sidebarAtom } from "./sidebarAtom";
import { clampSidebarWidth } from "./sidebarState";

/** What the server knows of the person it renders a page for. */
export interface AppSession {
  /** Covers the page's first reads; `lib/accessToken.ts` renews it. */
  accessToken: string;
  locale: UiLocale;
  /**
   * The language's messages, left out for English: the app's code already
   * holds those (`englishMessages`), so the page doesn't carry ~80 KB of
   * them twice.
   */
  messages?: PartialMessages;
  sessionId: string;
  sidebar: { defaultOpen: boolean; defaultWidth: number };
  /** The person's WorkOS user id. */
  userId: string;
}

/**
 * Sets the app up for its first render, the same on the server and in the
 * browser: who is signed in, their language and the sidebar they left.
 */
export const openSession = (
  { registry }: AppStore,
  { locale, messages, sessionId, sidebar, userId }: AppSession
) => {
  registry.set(localeAtom, { locale, messages: messages ?? englishMessages });
  registry.set(sessionAtom, {
    ...NO_SESSION,
    phase: "checking",
    sessionId,
    userId,
  });
  registry.set(sidebarAtom, {
    isMobile: false,
    isResizing: false,
    open: sidebar.defaultOpen,
    openMobile: false,
    width: clampSidebarWidth(sidebar.defaultWidth),
  });
};
