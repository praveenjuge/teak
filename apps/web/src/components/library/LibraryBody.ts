import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import { loadPart } from "@/lib/loadPart";
import { TileCard } from "../cards/CardTile";
import { TrashRetentionNote } from "../cards/TrashControls";
import { CardsGrid } from "../feedback/CardSkeleton";
import { VaultSetupState } from "../feedback/VaultSetupState";
import { SmartQueryChips } from "../folders/SmartQueryChips";
import { smartQueryProps } from "../folders/smartQueryProps";
import { ComposerProps } from "../forms/Composer";
import { LibraryGrid } from "../grids/LibraryGrid";
import { SelectableGridProps } from "../grids/SelectableGrid";
import { PinnedStrip } from "../pinned";
import { DidYouMean } from "../search/DidYouMean";
import { RelatedResultsToggle } from "../search/RelatedResultsToggle";
import type { EmptyLibraryEvent } from "./EmptyLibrary";
import { EmptySchema } from "./emptyState";

// Populated libraries don't need the empty library's code on first load.
export const EmptyLibrary = Component.lazy("EmptyLibrary", () =>
  loadPart(
    () => import("./EmptyLibrary"),
    (module) => module.EmptyLibrary
  )
);
if (import.meta.env.SSR || process.env.NODE_ENV === "test") {
  // The server renders in one go, so the code has to be here first.
  await EmptyLibrary.preload();
}

const Names = Schema.declare(
  (value: unknown): value is ReadonlySet<string> => value instanceof Set
);
const Forwarded = Schema.declare(
  (value: unknown): value is typeof EmptyLibraryEvent.Type =>
    typeof value === "object" && value !== null && "_tag" in value
);

const Own = UiSchema.TaggedEnum({
  Opened: {
    card: TileCard,
    /** The grid takes the focus back when the card closes. */
    fromGrid: Schema.Boolean,
  },
  EditedTags: { card: TileCard },
  LeftFolder: { added: Schema.Boolean },
  NeededMore: {},
  ToggledRelated: {},
  /** Something pressed where the cards would be. */
  Empty: { event: Forwarded },
});
export type LibraryBodyEvent = typeof Own.Type;

/** The library under its header: the pinned strip, and the cards or why there are none. */
export const LibraryBody = Html.component({
  name: "LibraryBody",
  props: Schema.Struct({
    /** What shows instead of the grid when it has no cards. */
    empty: EmptySchema,
    grid: Schema.Struct(SelectableGridProps),
    onOpenCard: ComposerProps.fields.onOpenCard,
    /** The card open beside the library. */
    openId: Schema.NullOr(Schema.String),
    pinned: Schema.Array(TileCard),
    /** Whether related cards show, or null with none to hide. */
    related: Schema.NullOr(Schema.Boolean),
    /** The vault is being made, so there is nothing else to show. */
    settingUp: Schema.Boolean,
    showsComposer: Schema.Boolean,
    /** A smart folder's own search. */
    smartQuery: Schema.NullOr(
      Schema.Struct({
        folderNames: Schema.UndefinedOr(Names),
        query: Schema.String,
      })
    ),
    /** A better spelling, offered above cards that lack the search's words. */
    suggestion: Schema.NullOr(Schema.String),
    trash: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Own,
  events: Own,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const {
      empty,
      grid,
      onOpenCard,
      openId,
      pinned,
      related,
      settingUp,
      showsComposer,
      smartQuery,
      suggestion,
      trash,
    } = h.props;
    const cards = () => {
      if (grid.cards.length > 0) {
        return LibraryGrid(h, {
          key: "grid",
          props: { ...grid, onOpenCard, openId, showsComposer },
          onEmit: {
            EditedTags: ({ card }) => Own.EditedTags({ card }),
            LeftFolder: ({ added }) => Own.LeftFolder({ added }),
            NeededMore: () => Own.NeededMore(),
            Opened: ({ card }) => Own.Opened({ card, fromGrid: true }),
          },
        });
      }
      return empty._tag === "Loading"
        ? CardsGrid(h, { key: "loading" })
        : EmptyLibrary(h, {
            key: "empty",
            props: { empty, onOpenCard },
            onEmit: (event) => Own.Empty({ event }),
            fallback: () => CardsGrid(h, { key: "loading" }),
          });
    };
    return h.div.class("no-box").children(
      smartQuery &&
        SmartQueryChips(h, {
          key: "query",
          props: smartQueryProps(
            { ...smartQuery, className: "library-query" },
            h.reads.i18n.t
          ),
        }),
      trash && !settingUp && TrashRetentionNote(h, { key: "retention" }),
      settingUp && VaultSetupState(h, { key: "setup" }),
      suggestion !== null &&
        !settingUp &&
        DidYouMean(h, {
          key: "suggestion",
          props: { class: "library-did-you-mean", suggestion },
          onEmit: (event) => Own.Empty({ event }),
        }),
      related !== null &&
        !settingUp &&
        RelatedResultsToggle(h, {
          key: "related",
          props: { showRelated: related },
          onEmit: { ToggledRelated: () => Own.ToggledRelated() },
        }),
      PinnedStrip(h, {
        key: "pinned",
        props: { cards: pinned, openId },
        onEmit: {
          EditedTags: ({ card }) => Own.EditedTags({ card }),
          Opened: ({ card }) => Own.Opened({ card, fromGrid: false }),
        },
      }),
      !settingUp && cards()
    );
  },
});
