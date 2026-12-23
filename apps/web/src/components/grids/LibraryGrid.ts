import { Effect, Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { followShortcuts } from "@/lib/followShortcuts";
import { observeResize } from "@/lib/scoped";
import { CARD_ID_ATTRIBUTE } from "../cards/cardElement";
import { Composer, ComposerProps } from "../forms/Composer";
import { GRID_COLUMNS_TEMPLATE, GRID_GUTTER } from "./gridColumns";
import { focusCard } from "./gridTracker";
import {
  SelectableGrid,
  SelectableGridEvent,
  SelectableGridProps,
} from "./SelectableGrid";

/** The empty composer: the server draws the grid around it. */
const COMPOSER_MIN_HEIGHT = 144;

const Resized = UiSchema.TaggedEnum({ Resized: { height: Schema.Number } });
const Message = Schema.Union([SelectableGridEvent, Resized]);

const nothingFocused = () =>
  document.activeElement === null || document.activeElement === document.body;

/** J or K with nothing focused goes to the grid's tab stop. */
const EnterGrid = Mount.make("EnterGrid", {}, (grid: HTMLElement) => {
  const run = () => {
    const card = grid.querySelector<HTMLElement>(
      `[${CARD_ID_ATTRIBUTE}][tabindex="0"]`
    );
    if (card) {
      focusCard(card);
    }
  };
  const shortcuts = [
    { keys: "j", run, when: nothingFocused },
    { keys: "k", run, when: nothingFocused },
  ];
  return Effect.andThen(
    followShortcuts(() => shortcuts),
    Effect.never
  );
});

const FollowHeight = Mount.makeStream(
  "FollowHeight",
  {},
  (composer: HTMLElement) =>
    Stream.callback<typeof Resized.Type>((queue) =>
      observeResize(composer, () => {
        Queue.offerUnsafe(
          queue,
          Resized.Resized({ height: composer.getBoundingClientRect().height })
        );
      })
    )
);

/** The library's grid, with the composer over the cell it keeps for it. */
export const LibraryGrid = Html.component({
  name: "LibraryGrid",
  props: Schema.Struct({
    ...SelectableGridProps,
    onOpenCard: ComposerProps.fields.onOpenCard,
    /** The card open beside the library. */
    openId: Schema.NullOr(Schema.String),
    showsComposer: Schema.Boolean,
  }),
  model: Schema.Struct({ composerHeight: Schema.Number }),
  message: Message,
  events: SelectableGridEvent,
}).make({
  init: () => ({ composerHeight: COMPOSER_MIN_HEIGHT }),
  update: ($, message) =>
    message._tag === "Resized"
      ? $.evolve({ composerHeight: message.height })
      : $.emit(message),
  view: (h, { composerHeight }) => {
    const { onOpenCard, showsComposer, ...grid } = h.props;
    // The composer stays its own element over the cell the grid keeps for
    // it, so nothing the grid does takes its focus or its text.
    return h.div
      .attr("data-slot", "card-grid")
      .class("relative")
      .onMount(EnterGrid())
      .children(
        showsComposer &&
          h.div
            .key("composer")
            .class(
              "pointer-events-none absolute inset-x-0 top-0 z-1 grid items-start"
            )
            .style({
              gap: `${GRID_GUTTER}px`,
              gridTemplateColumns: GRID_COLUMNS_TEMPLATE,
            })
            .children(
              h.div
                .class("pointer-events-auto")
                .onMount(FollowHeight())
                .children(
                  Composer(h, { props: { autoFocus: false, onOpenCard } })
                )
            ),
        SelectableGrid(h, {
          key: "cards",
          props: {
            ...grid,
            composerHeight: showsComposer ? composerHeight : null,
          },
          onEmit: (event) => event,
        })
      );
  },
});
