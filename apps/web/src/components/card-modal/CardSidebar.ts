import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiSchema from "effect/ui/UiSchema";
import { CardPreview } from "@/components/card-previews/CardPreview";
import { OpenedCard } from "@/lib/cardSchema";
import { I18n } from "@/lib/i18n";
import { CardPanel, panelEvents, panelProps } from "./CardPanel";
import { CardTitle, titleEvents } from "./CardTitle";
import {
  CardControl,
  Controls,
  deleteForeverButton,
  trashActions,
} from "./cardControls";
import { SIDEBAR_CLASS } from "./cardFrame";
import { describeCard } from "./cardHeading";
import { CardLayout } from "./cardModalFrame";
import { saveStateLabel } from "./cardModalText";

const { canPickType: _, card: __, ...panel } = panelProps;

const SaveStatus = Schema.NullOr(Schema.Literals(["error", "saved", "saving"]));

export const sidebarProps = {
  canPickType: Schema.Boolean,
  card: OpenedCard,
  controls: Controls,
  panel: Schema.Struct(panel),
  /** Null on a phone, whose header says it. */
  saveStatus: SaveStatus,
  /** The link's title as edited, or null where it has none. */
  title: Schema.NullOr(Schema.String),
};

export const sidebarEvents = {
  ...panelEvents,
  ...titleEvents,
  Pressed: { control: CardControl },
};
const Events = UiSchema.TaggedEnum(sidebarEvents);
const Message = UiSchema.TaggedEnum({
  ...sidebarEvents,
  FocusedDelete: {},
});

/** Everything under the card: its title and its details. */
export const CardSidebar = Html.component({
  name: "CardSidebar",
  props: Schema.Struct({
    ...sidebarProps,
    content: Schema.String,
    layout: CardLayout,
    /** The article shows, which has the title over it. */
    reading: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, event) => {
    switch (event._tag) {
      case "FocusedDelete":
        return $.emit(Events.Pressed({ control: "deleteForever" }));
      case "Pressed":
        // The question that opens gives focus back to this button, which
        // Safari doesn't focus on a click.
        return event.control === "deleteForever"
          ? $.run(
              HtmlCommand.focus(
                deleteForeverButton,
                () => Message.FocusedDelete(),
                { preventScroll: true }
              )
            )
          : $.emit(event);
      default:
        return $.emit(event);
    }
  },
  view: (h) => {
    const {
      canPickType,
      card,
      content,
      controls,
      layout,
      panel: details,
      reading,
      saveStatus,
      title,
    } = h.props;
    const { i18n } = h.reads;
    const shown = { card, controls, i18n };
    const press = (control: CardControl) => Message.Pressed({ control });
    // An article's own title is the card's, and a note or quote has none.
    const titled = !reading && describeCard(card, title, i18n).showTitle;
    return h.aside
      .attr("aria-label", i18n.t("cardModal.header")("detailsLabel"))
      .class(
        SIDEBAR_CLASS,
        "relative",
        // A line sets the details off from an article, or on a phone from
        // anything but a link's own picture.
        (reading || (layout === "sheet" && card.type !== "link")) && "border-t"
      )
      .children(
        // Always in the page, so screen readers hear "Saving…", "Saved" and
        // "Couldn't save" as they change, not only the first one. It fits in
        // the space over the title, so nothing under it moves.
        h.p
          .key("status")
          .attr("role", "status")
          .class(
            "panel:right-6 absolute top-0.5 right-5 text-xs",
            saveStatus === "error"
              ? "text-destructive"
              : "text-muted-foreground"
          )
          .children(
            saveStatus
              ? saveStateLabel(
                  saveStatus,
                  i18n.t("cardModal"),
                  i18n.t("common")
                )
              : ""
          ),
        h.div
          .key("header")
          .class("panel:px-6 space-y-4 px-5 pt-5 pb-1 empty:hidden")
          .children(
            titled &&
              CardTitle(h, {
                key: "title",
                onEmit: (event) => event,
                props: { card, title },
              }),
            titled &&
              card.type === "link" &&
              CardPreview(h, {
                key: "about",
                onEmit: () => undefined,
                props: {
                  canReplaceImage: false,
                  card,
                  content,
                  layout,
                  linkPart: "about",
                  uploadingPreviewUrl: null,
                },
              }),
            card.isDeleted && trashActions(h, shown, press)
          ),
        CardPanel(h, {
          key: "panel",
          onEmit: (event) => event,
          props: {
            ...details,
            canPickType,
            card,
          },
        })
      );
  },
});
