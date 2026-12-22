import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Subscription from "effect/ui/Subscription";
import * as UiSchema from "effect/ui/UiSchema";
import { CARD_DIALOG_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { listen } from "@/lib/scoped";

const Message = UiSchema.TaggedEnum({ Close: {} });

/** Where focus is while a card opens: nowhere, on its tile, or in its dialog. */
const AROUND_CARD = "[data-card-frame], [data-card-id]";

const isAroundCard = ({ target }: KeyboardEvent) =>
  target === document.body ||
  (target instanceof Element && target.closest(AROUND_CARD) !== null);

const escapes = Subscription.make(
  "CardEscape",
  Stream.callback<typeof Message.Type>((queue) => {
    const listenFor = (
      isOurs: (event: KeyboardEvent) => boolean,
      capture: boolean
    ) =>
      listen(
        window,
        "keydown",
        (event: KeyboardEvent) => {
          if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.isComposing &&
            isOurs(event)
          ) {
            event.preventDefault();
            event.stopPropagation();
            Queue.offerUnsafe(queue, Message.Close());
          }
        },
        { capture }
      );
    return Effect.all(
      [
        // The outline can be gone before what a key does in it is done.
        listenFor(
          () => document.querySelector(`[${CARD_DIALOG_ATTRIBUTE}]`) === null,
          true
        ),
        // The card's own dialog is on the page a moment before it listens.
        // This comes after every other listener, which cancel what they take.
        listenFor(isAroundCard, false),
      ],
      { discard: true }
    );
  })
);

/**
 * Closes a card on an Escape pressed while its dialog takes over from the
 * outline that stands in for it. It belongs to the page, so it stays through
 * the change.
 */
export const CardEscape = Html.component({
  name: "CardEscape",
  props: Schema.Struct({ open: Schema.Boolean }),
  model: Schema.Null,
  message: Message,
  events: Message,
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  subscriptions: ({ props }) => [props.open && escapes],
  view: (h) => h.span.attr("hidden", ""),
});
