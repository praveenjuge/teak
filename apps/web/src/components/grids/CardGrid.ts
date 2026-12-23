import { SEARCH_DEFAULT_CARD_LIMIT } from "@teak/shared";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { spinner } from "@/components/ui/parts";
import { type CardActionId, GRID_CARD_ACTIONS } from "@/lib/cardActions";
import { I18n } from "@/lib/i18n";
import { TileCard } from "../cards/CardTile";
import { GridCard, GridCardEvent } from "../cards/GridCard";
import { type CardWithUrls, isOptimisticCard } from "../cards/types";
import { tileSizes } from "../media/gridTileWidth";
import {
  columnsForWidth,
  GRID_COLUMNS_TEMPLATE,
  GRID_GUTTER,
} from "./gridColumns";
import { rememberedGrid } from "./gridMemory";
import { priorityCardIds } from "./gridPriority";
import {
  Frame,
  GridReport,
  Heights,
  KEY_ATTRIBUTE,
  NearEnd,
  TrackGrid,
} from "./gridTracker";
import { columnWidthOf, keysInWindow, planMasonry } from "./masonryWindow";

/** The cell kept for the composer, which the page draws over it. */
export const COMPOSER_KEY = "add-form";
/** As many cards as show at first, and as many more at each end. */
export const GRID_BATCH = SEARCH_DEFAULT_CARD_LIMIT;

/** How many cards a list shows at first: as many as when it was left. */
export const firstVisible = (listKey: string, cards: number) =>
  Math.min(rememberedGrid(listKey)?.visible || GRID_BATCH, cards);

export const CardGridEvent = UiSchema.TaggedEnum({
  Card: { card: TileCard, event: GridCardEvent },
  /** This many of the cards show now. */
  Grew: { visible: Schema.Number },
  NeededMore: {},
});

const Message = Schema.Union([
  GridReport,
  UiSchema.TaggedEnum({
    Card: { card: TileCard, event: GridCardEvent },
    Changed: { reset: Schema.Boolean, settled: Schema.Boolean },
  }),
]);

const navigable = (cards: readonly CardWithUrls[], visible: number) =>
  cards.slice(0, visible).filter(({ id }) => !isOptimisticCard(id));

const ACTIONS: CardActionId[] = [...GRID_CARD_ACTIONS];

/**
 * A masonry grid of cards that renders only those near the screen. Each goes
 * under the shortest column, at the height it measured when it last rendered;
 * one that hasn't rendered yet counts as square until it does. The grid keeps
 * its full height, so the page scrolls as if every card were there, and the
 * card that has the focus stays rendered wherever it is.
 *
 * Before the page has a width (the server render and the first paint) the
 * cards flow in plain grid rows, all of them, as a page without script would
 * show them.
 */
export const CardGrid = Html.component({
  name: "CardGrid",
  props: Schema.Struct({
    cards: Schema.Array(TileCard),
    /** How tall the composer is, or null in a list without one. */
    composerHeight: Schema.NullOr(Schema.Number),
    /** The folder the page shows, when a card can be taken out of it. */
    folderId: Schema.NullOr(Schema.String),
    hasMore: Schema.Boolean,
    loadingMore: Schema.Boolean,
    /** The card open beside the library. */
    openId: Schema.NullOr(Schema.String),
    /** Another list: it starts from the top again. */
    resetKey: Schema.String,
    selected: Schema.Array(Schema.String),
    selecting: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** The card that has, or last had, the focus, and its place. */
    active: Schema.NullOr(
      Schema.Struct({ cardId: Schema.String, index: Schema.Number })
    ),
    frame: Schema.NullOr(Frame),
    heights: Schema.NullOr(Heights),
    /** More cards were asked for, and haven't come. */
    requested: Schema.Boolean,
    visible: Schema.Number,
  }),
  message: Message,
  events: CardGridEvent,
  reads: { i18n: I18n },
}).make({
  init: ({ props }) => {
    const before = rememberedGrid(props.resetKey);
    return {
      active: null,
      frame: before?.frame ?? null,
      heights: before?.heights ?? null,
      requested: false,
      visible: firstVisible(props.resetKey, props.cards.length),
    };
  },
  onPropsChange: (props, previous) => {
    const reset = props.resetKey !== previous.resetKey;
    const settled =
      props.cards.length !== previous.cards.length ||
      (previous.loadingMore && !props.loadingMore);
    return reset || settled || props.cards !== previous.cards
      ? { _tag: "Changed", reset, settled }
      : undefined;
  },
  update: ($, message) => {
    const { cards, hasMore, loadingMore } = $.props;
    const { active, requested, visible } = $.model;
    const show = (count: number) => {
      const next = Math.min(count, cards.length);
      return next === visible
        ? $.model
        : $.evolve({ visible: next }).emit(
            CardGridEvent.Grew({ visible: next })
          );
    };
    switch (message._tag) {
      case "Framed":
        return $.evolve({ frame: message.frame });
      case "Measured":
        return $.evolve({ heights: message.heights });
      case "Focused": {
        const { cardId } = message;
        const index = navigable(cards, visible).findIndex(
          ({ id }) => id === cardId
        );
        return $.evolve({ active: { cardId, index } });
      }
      case "RanOut":
        if (visible < cards.length) {
          return show(visible + GRID_BATCH);
        }
        return hasMore && !loadingMore && !requested
          ? $.evolve({ requested: true }).emit(CardGridEvent.NeededMore())
          : $.model;
      case "Card":
        return $.emit(message);
      default: {
        const { reset, settled } = message;
        const count =
          reset || visible === 0
            ? Math.min(GRID_BATCH, cards.length)
            : Math.min(visible, cards.length);
        const ids = navigable(cards, count).map(({ id }) => id);
        let next = active;
        if (active) {
          const index = ids.indexOf(active.cardId);
          const place = Math.min(Math.max(active.index, 0), ids.length - 1);
          const cardId = index < 0 ? ids[place] : active.cardId;
          next = cardId ? { cardId, index: index < 0 ? place : index } : null;
        }
        const changed = $.evolve({
          active: next,
          requested: requested && !(reset || settled),
          visible: count,
        });
        return count === visible
          ? changed
          : changed.emit(CardGridEvent.Grew({ visible: count }));
      }
    }
  },
  view: (h, { active, frame, heights, visible }) => {
    const {
      cards,
      composerHeight,
      folderId,
      hasMore,
      loadingMore,
      openId,
      resetKey,
      selected,
      selecting,
    } = h.props;
    const shownCards = cards.slice(0, visible);
    const byKey = new Map(shownCards.map((card) => [card.id as string, card]));
    const keys = [
      ...(composerHeight === null ? [] : [COMPOSER_KEY]),
      ...byKey.keys(),
    ];
    const tabStop =
      active && byKey.has(active.cardId)
        ? active.cardId
        : (navigable(shownCards, visible)[0]?.id ?? null);
    const priority = priorityCardIds(shownCards);
    const picked = new Set(selected);

    const columns = frame ? columnsForWidth(frame.width) : 0;
    const columnWidth = frame
      ? columnWidthOf(frame.width, columns, GRID_GUTTER)
      : 0;
    const known = heights?.width === columnWidth ? heights.byKey : undefined;
    const plan =
      frame &&
      planMasonry({
        columns,
        estimate: columnWidth,
        gutter: GRID_GUTTER,
        heightOf: (key) => known?.get(key),
        keys,
        rtl: frame.rtl,
        width: frame.width,
      });
    // The composer and the tab stop stay, so Tab always has them to land on,
    // and so does the open card, for the page to scroll to.
    const shown =
      plan && frame
        ? keysInWindow(
            plan,
            keys,
            frame.from,
            frame.to,
            new Set([
              COMPOSER_KEY,
              tabStop ?? COMPOSER_KEY,
              openId ?? COMPOSER_KEY,
            ])
          )
        : keys;
    const sizes = tileSizes(columnWidth);

    const cell = (key: string) => {
      const card = byKey.get(key);
      const placement = plan?.placements.get(key);
      const element = h.div
        .attr(KEY_ATTRIBUTE, key)
        // Placed cards are new elements: moving the ones the server painted
        // in rows would count as a layout shift.
        .key(placement && card ? `placed:${key}` : key)
        .class(placement && "absolute top-0 left-0")
        .style(
          placement
            ? {
                transform: `translate(${placement.left}px,${placement.top}px)`,
                width: `${columnWidth}px`,
              }
            : {}
        );
      if (!card) {
        return element.children(
          h.div.style({ height: `${composerHeight ?? 0}px` })
        );
      }
      return element.children(
        GridCard(h, {
          key,
          props: {
            actions: ACTIONS,
            card,
            draggable: true,
            inFolder:
              folderId !== null &&
              !card.isDeleted &&
              ((card.folderIds ?? []) as string[]).includes(folderId),
            isPriority: priority.has(key),
            open: key === openId,
            selected: picked.has(key),
            selecting,
            sizes,
            tabStop: key === tabStop,
          },
          onEmit: (event) => ({ _tag: "Card", card, event }) as const,
        })
      );
    };

    return h.div.class("contents").children(
      h.div
        .attrs({
          "data-item-count": String(keys.length),
          "data-slot": "masonry-layout",
        })
        .class(
          plan
            ? "relative overflow-clip [overflow-clip-margin:12px]"
            : "relative grid auto-rows-max content-start items-start"
        )
        .style(
          plan
            ? { height: `${plan.height}px` }
            : {
                gap: `${GRID_GUTTER}px`,
                gridTemplateColumns: GRID_COLUMNS_TEMPLATE,
              }
        )
        .onMount(
          TrackGrid({
            active: active?.cardId ?? null,
            columnWidth,
            listKey: resetKey,
            openId,
            shown,
            visible,
          }).pipe(Mount.map((report) => report))
        )
        .children(shown.map(cell)),
      cards.length > 0 &&
        (visible < cards.length || hasMore) &&
        h.div
          .key("end")
          .attr("aria-hidden", "true")
          .class("h-10 w-full")
          .onMount(
            NearEnd({ loading: loadingMore, total: cards.length, visible })
          ),
      loadingMore &&
        h.div
          .key("loading")
          .class("flex justify-center py-6")
          .children(
            spinner(
              h,
              h.reads.i18n.t("ui")("loading"),
              "text-muted-foreground size-5"
            )
          )
    );
  },
});
