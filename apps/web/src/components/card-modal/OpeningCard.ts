import { Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Subscription from "effect/ui/Subscription";
import * as UiSchema from "effect/ui/UiSchema";
import { listen } from "@/lib/scoped";
import { OpeningCardDialog } from "./OpeningCardDialog";

const Message = UiSchema.TaggedEnum({ Close: {} });

// The card's own dialog can replace this one between a key and what the key
// does here, so Escape closes the card at once.
const pressedEscape = Subscription.make(
  "OpeningCardEscape",
  Stream.callback<typeof Message.Type>((queue) =>
    listen(
      window,
      "keydown",
      (event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          Queue.offerUnsafe(queue, Message.Close());
        }
      },
      { capture: true }
    )
  )
);

/** Stands in for a card's dialog while its code loads. */
export const OpeningCard = Html.component({
  name: "OpeningCard",
  props: Schema.Struct({
    class: Schema.String,
    id: Schema.String,
    open: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  subscriptions: ({ props }) => [props.open && pressedEscape],
  view: (h) =>
    h.div.class("contents").children(
      OpeningCardDialog(h, {
        key: "outline",
        onEmit: { RequestedClose: () => Message.Close() },
        props: h.props,
      })
    ),
});
