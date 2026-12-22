import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { OpenedCard } from "@/lib/cardSchema";
import { I18n } from "@/lib/i18n";
import { observeIntersection } from "@/lib/scoped";
import { CardActionsMenu } from "./CardActionsMenu";
import { CardPanel, panelEvents, panelProps } from "./CardPanel";
import { CardTitle, SaveStatus, titleEvents } from "./CardTitle";
import {
  CardControl,
  Controls,
  deleteForeverButton,
  primaryButton,
  sidebarActions,
  trashActions,
} from "./cardControls";
import { SIDEBAR_CLASS } from "./cardFrame";
import { describeCard } from "./cardHeading";

const { addedInHeader: _, card: __, ...panel } = panelProps;

export const sidebarProps = {
  canPickType: Schema.Boolean,
  card: OpenedCard,
  controls: Controls,
  panel: Schema.Struct(panel),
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
  ScrolledPast: { past: Schema.Boolean },
});

/** Says when the buttons have scrolled out above the sidebar's top edge. */
const WatchButtons = Mount.makeStream(
  "WatchCardButtons",
  {},
  (buttons: HTMLDivElement) =>
    Stream.callback<typeof Message.cases.ScrolledPast.Type>((queue) =>
      observeIntersection(
        buttons,
        ({ boundingClientRect, isIntersecting, rootBounds }) => {
          Queue.offerUnsafe(
            queue,
            Message.ScrolledPast({
              past:
                !isIntersecting &&
                boundingClientRect.bottom <= (rootBounds?.top ?? 0) + 1,
            })
          );
        },
        { root: buttons.closest("aside"), threshold: 0 }
      )
    )
);

/**
 * The pinned buttons go away as the sidebar scrolls back up. Focus on one of
 * them would be lost with it, and the dialog's keys too.
 */
const KeepFocus = Mount.make(
  "KeepCardDialogFocus",
  { args: { pinned: Schema.Boolean } },
  (sidebar: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ pinned }) =>
      Effect.sync(() => {
        const { activeElement, body } = sidebar.ownerDocument;
        if (!pinned && activeElement === body) {
          sidebar
            .closest<HTMLElement>("[role=dialog]")
            ?.focus({ preventScroll: true });
        }
      })
    ).pipe(Effect.andThen(Effect.never))
);

/** Everything beside the card: its title, its buttons and its details. */
export const CardSidebar = Html.component({
  name: "CardSidebar",
  props: Schema.Struct(sidebarProps),
  model: Schema.Struct({ past: Schema.Boolean }),
  message: Message,
  events: Events,
  reads: { i18n: I18n },
}).make({
  init: () => ({ past: false }),
  update: ($, event) => {
    switch (event._tag) {
      case "ScrolledPast":
        return $.evolve({ past: event.past });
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
  view: (h, { past }) => {
    const {
      canPickType,
      card,
      controls,
      panel: details,
      saveStatus,
      title,
    } = h.props;
    const { i18n } = h.reads;
    const shown = { card, controls, i18n };
    const press = (control: CardControl) => Message.Pressed({ control });
    const hasButtons = !(card.isDeleted || controls.mobile);
    const pinned = hasButtons && past;
    const menu = (trigger: "cell" | "icon") =>
      CardActionsMenu(h, {
        key: `more-${trigger}`,
        onEmit: ({ control }) => press(control),
        props: { card, controls, trigger },
      });
    return h.aside
      .attr("aria-label", i18n.t("cardModal.header")("detailsLabel"))
      .class(SIDEBAR_CLASS, "md:overflow-y-auto")
      .onMount(KeepFocus({ pinned }))
      .children(
        pinned &&
          h.div
            .key("pinned")
            .class("sticky top-0 z-20 h-0")
            .children(
              h.div
                .attr("data-testid", "pinned-card-actions")
                .class(
                  "fade-in-0 slide-in-from-top-1 animate-in border-border/60 bg-background/95 flex items-center gap-1 border-b px-5 py-2 backdrop-blur duration-150"
                )
                .children(
                  primaryButton(h, shown, press, "compact"),
                  h.span.class("flex-1"),
                  ...sidebarActions(h, shown, press, "icon"),
                  menu("icon")
                )
            ),
        h.div
          .key("header")
          .class("border-border/60 space-y-4 border-b px-5 pt-5 pb-5")
          .children(
            CardTitle(h, {
              key: "title",
              onEmit: (event) => event,
              props: { canPickType, card, saveStatus, title },
            }),
            card.isDeleted && trashActions(h, shown, press),
            hasButtons &&
              h.div
                .key("buttons")
                .class("flex flex-col gap-2")
                .onMount(WatchButtons())
                .children(
                  primaryButton(h, shown, press, "full"),
                  h.div
                    .class("grid auto-cols-fr grid-flow-col gap-0.5")
                    .children(
                      ...sidebarActions(h, shown, press, "cell"),
                      menu("cell")
                    )
                )
          ),
        CardPanel(h, {
          key: "panel",
          onEmit: (event) => event,
          props: {
            ...details,
            addedInHeader: !describeCard(card, title, i18n).showTitle,
            card,
          },
        })
      );
  },
});
