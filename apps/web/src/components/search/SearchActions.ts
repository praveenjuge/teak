import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Search } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { Reshuffle, ViewMenu, ViewMenuProps } from "./ViewMenu";

const Message = UiSchema.TaggedEnum({
  Open: {},
  Cancel: {},
  Reshuffle: {},
  Pick: { value: Schema.String },
});

/**
 * The buttons beside the search box: on a phone, opening and cancelling the
 * search, then Shuffle again and the View menu.
 */
export const SearchActions = Html.component({
  name: "SearchActions",
  props: Schema.Struct({
    /** The phone's search button, or null while the box shows. */
    open: Schema.NullOr(Schema.String),
    /** Set while a phone searches; the other buttons make room for the box. */
    cancel: Schema.NullOr(Schema.String),
    reshuffle: Schema.NullOr(Schema.String),
    view: Schema.NullOr(ViewMenuProps),
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { cancel, open, reshuffle, view } = h.props;
    const rest = cancel === null ? "contents" : "contents max-sm:hidden";
    return h.div.class("contents").children(
      open !== null &&
        h.button
          .attrs({ "aria-label": open, "data-slot": "button", type: "button" })
          .class(
            buttonVariants({ size: "icon", variant: "ghost" }),
            "text-muted-foreground size-9 shrink-0 sm:hidden"
          )
          .on("click", Message.Open())
          .children(Icon(h, Search, { class: "size-4" })),
      cancel !== null &&
        h.button
          .attrs({ "data-slot": "button", type: "button" })
          .class(
            buttonVariants({ variant: "ghost" }),
            "text-muted-foreground h-9 shrink-0 px-2 sm:hidden"
          )
          .on("mousedown", () => undefined, { preventDefault: true })
          .on("click", Message.Cancel())
          .children(cancel),
      reshuffle !== null &&
        h.div.class(rest).children(
          Reshuffle(h, {
            props: { label: reshuffle },
            onEmit: () => Message.Reshuffle(),
          })
        ),
      view !== null &&
        h.div.class(rest).children(
          ViewMenu(h, {
            props: view,
            onEmit: (event) => (event._tag === "Pick" ? event : undefined),
          })
        )
    );
  },
});
