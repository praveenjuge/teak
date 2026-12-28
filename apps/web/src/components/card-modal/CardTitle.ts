import "./open-card.css";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { OpenedCard } from "@/lib/cardSchema";
import { I18n } from "@/lib/i18n";
import { listen } from "@/lib/scoped";
import { describeCard } from "./cardHeading";

const events = {
  /** Null once the title is cleared: the card's own shows again. */
  ChangedTitle: { value: Schema.NullOr(Schema.String) },
  LeftTitle: {},
};
export const titleEvents = events;
const Events = UiSchema.TaggedEnum(events);
const Message = UiSchema.TaggedEnum({
  ...events,
  BlurredField: {},
  PressedEnter: {},
});

/** Out of the title to its dialog, which goes on hearing the card's keys. */
const LeaveField = Command.make("LeaveTitleField", {}, () =>
  Effect.sync(() => {
    const field = document.activeElement;
    if (field instanceof HTMLTextAreaElement) {
      field
        .closest<HTMLElement>("[role=dialog]")
        ?.focus({ preventScroll: true });
      field.blur();
    }
    return Component.noop;
  })
);

// A long title scrolls while it is edited, and shows its start again after.
const ShowStart = Mount.make(
  "ShowTitleStart",
  {},
  (field: HTMLTextAreaElement) =>
    Effect.andThen(
      listen(field, "blur", () => {
        field.scrollTop = 0;
      }),
      Effect.never
    )
);

/** A card's title, which a link's can edit. */
export const CardTitle = Html.component({
  name: "CardTitle",
  props: Schema.Struct({
    card: OpenedCard,
    title: Schema.NullOr(Schema.String),
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, event) => {
    switch (event._tag) {
      case "PressedEnter":
        return $.run(LeaveField.make({}));
      case "BlurredField": {
        const { card, title } = $.props;
        const { titleValue } = describeCard(card, title, $.reads.i18n);
        return $.emit(
          titleValue.trim()
            ? Events.LeftTitle()
            : Events.ChangedTitle({ value: null })
        );
      }
      default:
        return $.emit(event);
    }
  },
  view: (h) => {
    const { card, title: edited } = h.props;
    const { i18n } = h.reads;
    const t = i18n.t("cardModal");
    const { editable, title, titleValue } = describeCard(card, edited, i18n);
    if (!editable) {
      return h.h2
        .attrs({ dir: "auto", title })
        .class("card-title")
        .children(title);
    }
    const field = h.textarea
      .onMount(ShowStart())
      .attrs({
        "aria-label": t("header.titleLabel"),
        dir: "auto",
        maxlength: "512",
        placeholder: t("header.titlePlaceholder"),
        rows: "1",
      })
      .class("card-title-input")
      .value(titleValue)
      .on("input", ({ value }) =>
        Message.ChangedTitle({ value: value.replace(/\s*\n\s*/g, " ") })
      )
      .on("blur", Message.BlurredField())
      .on(
        "keydown",
        ({ composing, key }) =>
          key === "Enter" && !composing ? Message.PressedEnter() : undefined,
        { preventDefault: true }
      );
    return h.div.class("card-title-frame").children(field);
  },
});
