import { englishMessages } from "@teak/shared/i18n";
import type { AppStore } from "./appStore/store";
import { localeAtom } from "./localeAtom";
import type { AppSession } from "./pageData";
import { NO_SESSION, sessionAtom } from "./sessionAtom";
import { sidebarAtom } from "./sidebarAtom";
import { clampSidebarWidth } from "./sidebarState";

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
