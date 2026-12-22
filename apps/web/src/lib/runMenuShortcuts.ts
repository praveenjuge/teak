import { Effect } from "effect";
import * as Mount from "effect/ui/Mount";
import { runMenuItemShortcut } from "./menuShortcuts";
import { listen } from "./scoped";

/**
 * Runs the item whose shortcut is pressed. It listens on the document, since
 * type-to-find hears keys at the view's root before the menu itself does.
 */
export const runShortcuts = Mount.make(
  "RunMenuShortcuts",
  {},
  (element: HTMLDivElement) =>
    Effect.andThen(
      listen<Document, KeyboardEvent>(
        element.ownerDocument,
        "keydown",
        (event) => {
          if (event.target instanceof Node && element.contains(event.target)) {
            runMenuItemShortcut(event, element);
          }
        },
        { capture: true }
      ),
      Effect.never
    )
);
