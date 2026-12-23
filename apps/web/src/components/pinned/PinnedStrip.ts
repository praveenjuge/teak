import { captureEvent } from "@teak/shared/analytics";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { GripVertical, Pin } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/toast";
import { writer } from "@/lib/appStore/ui";
import { type CardActionId, STRIP_CARD_ACTIONS } from "@/lib/cardActions";
import { reorderPinnedCards } from "@/lib/cardMutations";
import type { CardGridSource } from "@/lib/cardRunner";
import { currentTranslations, I18n } from "@/lib/i18n";
import { movedIds } from "@/lib/pinnedCards";
import { TileCard } from "../cards/CardTile";
import { LazyCardFolders, LazyEditLink } from "../cards/cardDialogs";
import { GridCard, GridCardEvent } from "../cards/GridCard";
import type { CardWithUrls } from "../cards/types";
import { gridCommands, RunCard } from "../grids/gridCommands";
import { GridKey, GridKeys } from "../grids/gridKeyListener";
import { tileSizes } from "../media/gridTileWidth";
import { HANDLE, ITEM, LIST, StripReport, TrackStrip } from "./stripTracker";

const HELP_ID = "pinned-strip-help";
const TITLE_ID = "pinned-strip-title";
const ITEM_CLASS =
  "relative w-48 shrink-0 cursor-grab touch-pan-x snap-start sm:w-56 [--card-tile-height:10.5rem] [&_[data-card-footer]]:hidden [&:has(~[data-dragging])]:translate-x-1.5 [[data-dragging]~&]:-translate-x-1.5 data-dragging:z-30 data-dragging:cursor-grabbing data-dragging:opacity-80 data-dragging:[translate:var(--sortable-drag-x)_var(--sortable-drag-y)]";
const ACTIONS: CardActionId[] = [...STRIP_CARD_ACTIONS];

export const PinnedStripEvent = UiSchema.TaggedEnum({
  Opened: {
    card: TileCard,
    from: Schema.NullOr(Schema.Struct({ x: Schema.Number, y: Schema.Number })),
  },
  /** The page edits one card's tags in its own dialog. */
  EditedTags: { card: TileCard },
});

const Asked = Schema.Struct({
  cardId: Schema.String,
  dialog: Schema.Literals(["folders", "link"]),
});

const Message = Schema.Union([
  GridKey,
  StripReport,
  UiSchema.TaggedEnum({
    Card: { card: TileCard, event: GridCardEvent },
    Dismissed: {},
  }),
]);

class ReorderPins extends Command.Service<ReorderPins>()("pinned/ReorderPins", {
  args: { cardIds: Schema.Array(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const reorder = yield* writer(reorderPinnedCards);
      return ({ cardIds }) =>
        reorder({ cardIds: [...cardIds] }).pipe(
          Effect.match({
            onFailure: (error) => {
              captureClientException(error, {
                operation: "card.reorder_pins",
              });
              toast.error(words().t("hooks.pinnedCards")("failed.reorder"));
            },
            onSuccess: () => {
              captureEvent("card_pins_reordered", {
                count: cardIds.length,
                source: "strip",
              });
            },
          })
        );
    })
  );
}

/** The pinned cards in a row above Everything, in the order they were put. */
export const PinnedStrip = Html.component({
  name: "PinnedStrip",
  props: Schema.Struct({
    cards: Schema.Array(TileCard),
    /** The card open beside the library. */
    openId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    /** The last dialog, which stays while it closes. */
    asked: Schema.NullOr(Asked),
    asking: Schema.Boolean,
    /** Where a card was just moved, said to screen readers. */
    moved: Schema.NullOr(
      Schema.Struct({ count: Schema.Number, position: Schema.Number })
    ),
    sortable: Schema.Boolean,
  }),
  message: Message,
  events: PinnedStripEvent,
  reads: { i18n: I18n },
})
  .make({
    init: () => ({ asked: null, asking: false, moved: null, sortable: false }),
    update: ($, message) => {
      const { cards } = $.props;
      const act = (
        action: CardActionId,
        card: CardWithUrls,
        source: CardGridSource
      ) => {
        if (!STRIP_CARD_ACTIONS.has(action)) {
          return $.model;
        }
        switch (action) {
          case "addTags":
            return $.emit(PinnedStripEvent.EditedTags({ card }));
          // The card copies itself, and only the grid picks cards.
          case "copy":
          case "select":
            return $.model;
          default:
            return $.run(RunCard.make({ action, card, source }));
        }
      };
      switch (message._tag) {
        case "Sortable":
          return $.evolve({ sortable: true });
        case "Moved": {
          const { from, to } = message;
          return $.evolve({
            moved: { count: cards.length, position: to + 1 },
          }).run(
            ReorderPins.make({
              cardIds: movedIds(
                cards.map(({ id }) => id as string),
                from,
                to
              ),
            })
          );
        }
        case "CardKey":
          return act(message.action, message.card, "shortcut");
        case "Card": {
          const { card, event } = message;
          switch (event._tag) {
            case "Pressed":
              return $.emit(
                PinnedStripEvent.Opened({ card, from: event.from })
              );
            case "Acted":
              return act(event.action, card, "grid");
            case "EditedFolders":
              return $.evolve({
                asked: { cardId: card.id, dialog: "folders" },
                asking: true,
              });
            case "EditedLink":
              return $.evolve({
                asked: { cardId: card.id, dialog: "link" },
                asking: true,
              });
            default:
              return $.model;
          }
        }
        case "Dismissed":
          return $.evolve({ asking: false });
        // Nothing is picked here.
        default:
          return $.model;
      }
    },
    view: (h, { asked, asking, moved, sortable }) => {
      const { cards, openId } = h.props;
      if (cards.length === 0) {
        return h.div.class("contents").children();
      }
      const t = h.reads.i18n.t("pinned.strip");
      const askedCard = cards.find(({ id }) => id === asked?.cardId);
      const dismissed = () => ({ _tag: "Dismissed" }) as const;

      const slot = (card: CardWithUrls) =>
        h.li
          .key(card.id)
          .attrs({ "data-pinned-card-id": card.id, [ITEM]: card.id })
          .class(ITEM_CLASS)
          .children(
            GridCard(h, {
              key: card.id,
              props: {
                actions: ACTIONS,
                card,
                draggable: false,
                inFolder: false,
                isPriority: false,
                open: card.id === openId,
                selected: false,
                selecting: false,
                sizes: tileSizes(0),
                tabStop: true,
              },
              onEmit: (event) => ({ _tag: "Card", card, event }) as const,
            }),
            sortable &&
              h.span
                .attrs({ "aria-hidden": "true", [HANDLE]: "" })
                .class(
                  "bg-background/90 text-muted-foreground absolute bottom-1 left-1 z-10 hidden size-9 touch-none items-center justify-center rounded-full shadow-xs [@media(any-pointer:coarse)]:flex"
                )
                .children(Icon(h, GripVertical, { class: "size-4" }))
          );

      return h.section
        .attr("aria-labelledby", TITLE_ID)
        .class(
          "bg-muted/50 relative mt-3 mb-6 rounded-2xl px-4 pt-2 pb-0 sm:px-5 sm:pt-3 sm:pb-1 [&_[data-pin-mark]]:hidden"
        )
        .onMount(
          GridKeys({
            addToFolder: false,
            allSelectedFavorited: false,
            cards,
            hasSelection: false,
            isSelectionMode: false,
            view: "library",
          }).pipe(Mount.map((key) => key))
        )
        .children(
          h.span
            .attrs({ "aria-hidden": "true", "data-pinned-badge": "" })
            .class(
              "bg-background text-muted-foreground absolute -top-3 left-3 flex size-6 items-center justify-center rounded-full border shadow-xs sm:left-4"
            )
            .children(Icon(h, Pin, { class: "size-3" })),
          h.h2.attr("id", TITLE_ID).class("sr-only").children(t("title")),
          h.ul
            .attrs({
              "aria-describedby": HELP_ID,
              "aria-label": t("ariaLabel"),
              "data-pinned-strip": "",
              "data-sortable": sortable ? "" : undefined,
              [LIST]: "pinned",
            })
            .class("-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pt-1 pb-3")
            .onMount(
              TrackStrip({ ids: cards.map(({ id }) => id as string) }).pipe(
                Mount.map((report) => report)
              )
            )
            .children(cards.map(slot)),
          h.p.attr("id", HELP_ID).class("sr-only").children(t("instructions")),
          h.p
            .attrs({ "aria-live": "polite", role: "status" })
            .class("sr-only")
            .children(moved ? t("moved", moved) : ""),
          asking &&
            askedCard &&
            asked?.dialog === "folders" &&
            LazyCardFolders(h, {
              key: `folders:${askedCard.id}`,
              props: {
                cardId: askedCard.id,
                folderIds: (askedCard.folderIds ?? []) as string[],
              },
              onEmit: { Close: dismissed },
            }),
          askedCard?.url &&
            asked?.dialog === "link" &&
            LazyEditLink(h, {
              key: `link:${askedCard.id}`,
              props: {
                cardId: askedCard.id,
                open: asking,
                url: askedCard.url,
              },
              onEmit: { Close: dismissed, Closed: () => undefined },
            })
        );
    },
  })
  .pipe(Component.provide(Layer.merge(gridCommands, ReorderPins.layer)));
