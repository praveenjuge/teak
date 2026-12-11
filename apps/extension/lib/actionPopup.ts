import { Effect } from "effect";
import { browser } from "wxt/browser";
import { browserCall } from "./browserCall";

type ActionApi = { openPopup?: () => Promise<void> } | null | undefined;

/**
 * Opens the toolbar popup and says whether it opened. Browsers without
 * `action.openPopup` (Chrome before 127 and some Chromium browsers) and a
 * call outside a user action both answer false instead of failing, so the
 * save that asked for the popup still goes ahead.
 */
export const openActionPopup = (
  action: ActionApi = browser.action
): Effect.Effect<boolean> => {
  const open = action?.openPopup;
  return typeof open === "function"
    ? browserCall("action.openPopup", () => open.call(action)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false)
      )
    : Effect.succeed(false);
};
