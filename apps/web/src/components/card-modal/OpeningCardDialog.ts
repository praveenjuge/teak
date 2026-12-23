import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { DialogDismissReason } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import { cardFrame, sidebarSkeleton, stageSkeleton } from "./cardFrame";
import {
  CARD_SCROLLER_CLASS,
  CardLayout,
  cardSurfaceClass,
} from "./cardModalFrame";

const Message = UiSchema.TaggedEnum({
  RequestedClose: { reason: DialogDismissReason },
});

/** The card dialog's outline, while its code is still loading. */
export const OpeningCardDialog = Html.component({
  name: "OpeningCardDialog",
  props: Schema.Struct({
    class: Schema.String,
    id: Schema.String,
    layout: CardLayout,
    open: Schema.Boolean,
    overDeck: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: Message,
  events: Message,
  reads: { i18n: I18n },
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { class: className, id, layout, open, overDeck } = h.props;
    const { t } = h.reads.i18n;
    return cardFrame(
      h,
      {
        busy: true,
        class: className,
        id,
        layout,
        open,
        overDeck,
        title: t("cardModal.header")("openingCard"),
      },
      (reason) => Message.RequestedClose({ reason }),
      [
        h.div
          .class(cardSurfaceClass(layout))
          .children(
            h.div
              .class(CARD_SCROLLER_CLASS)
              .children(
                h.div
                  .class("flex min-w-0 flex-col")
                  .children(...stageSkeleton(h, t("ui")("loading"))),
                sidebarSkeleton(h)
              )
          ),
      ]
    );
  },
});
