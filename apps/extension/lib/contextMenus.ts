import { Effect, Semaphore } from "effect";
import { type Browser, browser } from "wxt/browser";
import type { ContextMenuAction } from "../types/contextMenu";
import { browserCall } from "./browserCall";
import type { BackgroundStrings } from "./locale";

type MenuContext = `${Browser.contextMenus.ContextType}`;

const MENUS: {
  contexts: [MenuContext, ...MenuContext[]];
  id: ContextMenuAction;
  title: "saveAsset" | "savePage" | "saveText";
}[] = [
  { id: "save-page", title: "savePage", contexts: ["page"] },
  {
    id: "save-asset",
    title: "saveAsset",
    contexts: ["image", "video", "audio", "link"],
  },
  { id: "save-text", title: "saveText", contexts: ["selection"] },
];

/**
 * Builds Teak's context menus in the given language. Each build waits for
 * the one before it, so two quick rebuilds never create an item twice, and a
 * failed build leaves the next one to try again.
 */
export const makeContextMenuBuilder = Effect.gen(function* () {
  const oneAtATime = yield* Semaphore.make(1);
  return (strings: BackgroundStrings): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* browserCall("contextMenus.removeAll", () =>
        browser.contextMenus.removeAll()
      );
      for (const menu of MENUS) {
        yield* browserCall("contextMenus.create", () =>
          browser.contextMenus.create({
            id: menu.id,
            title: strings.contextMenu(menu.title),
            contexts: menu.contexts,
          })
        );
      }
    }).pipe(Effect.ignore({ log: "Debug" }), oneAtATime.withPermits(1));
});
