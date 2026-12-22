import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { allFavorited, collectCardLinks } from "@/lib/bulkCardActions";
import type { CardActionId, SelectionAction } from "@/lib/cardActions";
import type { CardGridSource } from "@/lib/cardRunner";
import type { ClientCard } from "@/lib/cardTypes";
import { I18n } from "@/lib/i18n";
import { TileCard } from "../cards/CardTile";
import { type CardWithUrls, isOptimisticCard } from "../cards/types";
import { CardGrid, CardGridEvent, GRID_BATCH } from "./CardGrid";
import {
  type BulkTarget,
  CopyLinks,
  DeleteForever,
  GridAnswer,
  gridCommands,
  RunBulk,
  RunCard,
  TakeOutOfFolder,
} from "./gridCommands";
import { GridKey, GridKeys } from "./gridKeyListener";

const BulkActionBar = Component.lazy("BulkActionBar", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../selection/BulkActionBar")),
      (module) => module.BulkActionBar
    )
  )
);
const BulkTagsDialog = Component.lazy("BulkTagsDialog", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../selection/BulkTagsDialog")),
      (module) => module.BulkTagsDialog
    )
  )
);
const FolderPicker = Component.lazy("FolderPicker", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../folders/FolderPicker")),
      (module) => module.FolderPicker
    )
  )
);
const CardFolders = Component.lazy("CardFolders", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../folders/CardFolders")),
      (module) => module.CardFolders
    )
  )
);
const EditLink = Component.lazy("EditLink", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../cards/EditLink")),
      (module) => module.EditLink
    )
  )
);
const Confirmation = Component.lazy("Confirmation", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("@/components/ui/Confirmation")),
      (module) => module.Confirmation
    )
  )
);

const MAX_SUGGESTED_TAGS = 40;

const Folder = Schema.Struct({ id: Schema.String, name: Schema.String });

const Asked = UiSchema.TaggedEnum({
  Tags: { mode: Schema.Literals(["add", "remove"]) },
  PickFolder: { mode: Schema.Literals(["add", "move"]) },
  CardFolders: { cardId: Schema.String },
  EditLink: { cardId: Schema.String },
  /** `picked`: the selection, rather than one card from its own menu. */
  DeleteForever: {
    cardIds: Schema.Array(Schema.String),
    picked: Schema.Boolean,
  },
});

export const SelectableGridEvent = UiSchema.TaggedEnum({
  Opened: {
    card: TileCard,
    from: Schema.NullOr(Schema.Struct({ x: Schema.Number, y: Schema.Number })),
  },
  /** The page edits one card's tags in its own dialog. */
  EditedTags: { card: TileCard },
  /** Picking cards for `addToFolder` ended, with them added or not. */
  LeftFolder: { added: Schema.Boolean },
  NeededMore: {},
});

const Message = Schema.Union([
  CardGridEvent,
  GridKey,
  GridAnswer,
  UiSchema.TaggedEnum({
    AddingTo: {},
    BarActed: { action: Schema.declare(isSelectionAction) },
    BarCancelled: {},
    Dismissed: {},
    PickedFolder: { id: Schema.String, name: Schema.String },
    TypedTags: { tags: Schema.Array(Schema.String) },
    Confirmed: {},
  }),
]);

function isSelectionAction(value: unknown): value is SelectionAction {
  return typeof value === "string";
}

const asClient = (cards: readonly CardWithUrls[]) =>
  cards as unknown as ClientCard[];

const suggestedTags = (cards: readonly ClientCard[]) => {
  const byName = new Map<string, string>();
  for (const card of cards) {
    for (const tag of [...(card.tags ?? []), ...(card.aiTags ?? [])]) {
      if (!byName.has(tag.toLowerCase())) {
        byName.set(tag.toLowerCase(), tag);
      }
    }
  }
  return [...byName.values()]
    .sort((left, right) => left.localeCompare(right))
    .slice(0, MAX_SUGGESTED_TAGS);
};

/**
 * The grid with everything its cards can do: the menus and keys of each,
 * picking several, the bar across the top while they are picked, and the
 * dialogs these open.
 */
export const SelectableGrid = Html.component({
  name: "SelectableGrid",
  props: Schema.Struct({
    /** The page is for picking cards to add to this folder. */
    addToFolder: Schema.NullOr(Folder),
    cards: Schema.Array(TileCard),
    composerHeight: Schema.NullOr(Schema.Number),
    /** The folder the page shows, when a card can be taken out of it. */
    folder: Schema.NullOr(Folder),
    hasMore: Schema.Boolean,
    loadingMore: Schema.Boolean,
    resetKey: Schema.String,
    view: Schema.Literals(["archive", "library", "trash"]),
  }),
  model: Schema.Struct({
    /** The last dialog, which stays while it closes. */
    asked: Schema.NullOr(Asked),
    asking: Schema.Boolean,
    busy: Schema.Boolean,
    selected: Schema.Array(Schema.String),
    selecting: Schema.Boolean,
    visible: Schema.Number,
  }),
  message: Message,
  events: SelectableGridEvent,
  reads: { i18n: I18n },
})
  .make({
    init: ($) => ({
      asked: null,
      asking: false,
      busy: false,
      selected: [],
      selecting: $.props.addToFolder !== null,
      visible: Math.min(GRID_BATCH, $.props.cards.length),
    }),
    onPropsChange: (props, previous) =>
      props.addToFolder && props.addToFolder.id !== previous.addToFolder?.id
        ? { _tag: "AddingTo" }
        : undefined,
    update: ($, message) => {
      const { addToFolder, folder } = $.props;
      const cards = asClient($.props.cards);
      const { asked, busy, selected, selecting } = $.model;

      const ask = (next: typeof Asked.Type) =>
        $.evolve({ asked: next, asking: true });
      const exit = { selected: [], selecting: false };
      const cancel = () => {
        const left = $.evolve(exit);
        return addToFolder
          ? left.emit(SelectableGridEvent.LeftFolder({ added: false }))
          : left;
      };
      const toggle = (cardId: string) => {
        const next = selected.includes(cardId)
          ? selected.filter((id) => id !== cardId)
          : [...selected, cardId];
        return $.evolve({
          selected: next,
          selecting: next.length > 0 || addToFolder !== null,
        });
      };
      const actOnCard = (
        action: CardActionId,
        card: CardWithUrls,
        source: CardGridSource
      ) => {
        switch (action) {
          case "select":
            return selecting
              ? toggle(card.id)
              : $.evolve({ selected: [card.id], selecting: true });
          case "deleteForever":
            return ask(
              Asked.DeleteForever({ cardIds: [card.id], picked: false })
            );
          case "addTags":
            return $.emit(SelectableGridEvent.EditedTags({ card }));
          // The dialog marks a card done, and the card copies itself.
          case "copy":
          case "done":
            return $.model;
          default:
            return $.run(RunCard.make({ action, card, source }));
        }
      };
      const runBulk = (
        action: BulkCardAction,
        options: {
          folder?: typeof BulkTarget.Type;
          tags?: readonly string[];
        } = {},
        model: Partial<typeof $.model> = {}
      ) => {
        if (selected.length === 0 || busy) {
          return $.evolve(model);
        }
        const picked = new Set(selected);
        return $.evolve({ ...model, busy: true }).run(
          RunBulk.make({
            action,
            cardIds: selected,
            ...options,
            ...(options.folder
              ? {
                  priorFolderIds: new Map(
                    cards
                      .filter(({ id }) => picked.has(id))
                      .map((card) => [card.id, card.folderIds ?? []] as const)
                  ),
                }
              : {}),
          })
        );
      };
      const actOnSelection = (action: SelectionAction) => {
        switch (action) {
          case "deleteForever":
            return selected.length > 0
              ? ask(Asked.DeleteForever({ cardIds: selected, picked: true }))
              : $.model;
          case "addTags":
          case "removeTags":
            return ask(
              Asked.Tags({ mode: action === "addTags" ? "add" : "remove" })
            );
          case "addToFolder":
            return addToFolder
              ? runBulk(action, {
                  folder: {
                    folderId: addToFolder.id,
                    folderName: addToFolder.name,
                  },
                })
              : ask(Asked.PickFolder({ mode: "add" }));
          case "moveToFolder":
            return ask(Asked.PickFolder({ mode: "move" }));
          case "removeFromFolder":
            return folder
              ? runBulk(action, {
                  folder: { folderId: folder.id, folderName: folder.name },
                })
              : $.model;
          case "copyLinks": {
            const picked = new Set(selected);
            return $.run(
              CopyLinks.make({
                links: collectCardLinks(
                  cards.filter(({ id }) => picked.has(id))
                ),
              })
            );
          }
          default:
            return runBulk(action);
        }
      };

      switch (message._tag) {
        case "Grew":
          return $.evolve({ visible: message.visible });
        case "NeededMore":
          return $.emit(message);
        case "Card": {
          const { card, event } = message;
          switch (event._tag) {
            case "Pressed":
              return selecting
                ? toggle(card.id)
                : $.emit(
                    SelectableGridEvent.Opened({ card, from: event.from })
                  );
            case "Acted":
              return actOnCard(event.action, card, "grid");
            case "EditedFolders":
              return ask(Asked.CardFolders({ cardId: card.id }));
            case "EditedLink":
              return ask(Asked.EditLink({ cardId: card.id }));
            default:
              return folder
                ? $.run(
                    TakeOutOfFolder.make({
                      cardId: card.id,
                      folder: { folderId: folder.id, folderName: folder.name },
                    })
                  )
                : $.model;
          }
        }
        case "CardKey":
          return actOnCard(message.action, message.card, "shortcut");
        case "SelectionKey":
        case "BarActed":
          return actOnSelection(message.action);
        case "Cancelled":
        case "BarCancelled":
          return cancel();
        case "SelectedAll":
          return $.evolve({
            selected: cards
              .slice(0, $.model.visible)
              .map(({ id }) => id as string)
              .filter((id) => !isOptimisticCard(id)),
          });
        case "AddingTo":
          return $.evolve({ selected: [], selecting: true });
        case "Dismissed":
          return $.evolve({ asking: false });
        case "TypedTags":
          return asked?._tag === "Tags"
            ? runBulk(
                asked.mode === "remove" ? "removeTags" : "addTags",
                { tags: message.tags },
                { asking: false }
              )
            : $.model;
        case "PickedFolder": {
          const target = { folderId: message.id, folderName: message.name };
          const moves = asked?._tag === "PickFolder" && asked.mode === "move";
          return runBulk(
            moves ? "moveToFolder" : "addToFolder",
            {
              folder:
                moves && folder
                  ? {
                      ...target,
                      fromFolderId: folder.id,
                      fromFolderName: folder.name,
                    }
                  : target,
            },
            { asking: false }
          );
        }
        case "Confirmed":
          return asked?._tag === "DeleteForever"
            ? $.evolve({
                asking: false,
                ...(asked.picked ? exit : {}),
              }).run(DeleteForever.make({ cardIds: asked.cardIds }))
            : $.model;
        case "Ran": {
          const { failedIds } = message;
          if (failedIds.length > 0) {
            return $.evolve({
              busy: false,
              selected: failedIds,
              selecting: true,
            });
          }
          const done = $.evolve({ ...exit, busy: false });
          return addToFolder
            ? done.emit(SelectableGridEvent.LeftFolder({ added: true }))
            : done;
        }
        default:
          // Cards that stayed are picked again, to retry.
          return message.failedIds.length > 0 &&
            asked?._tag === "DeleteForever" &&
            asked.picked
            ? $.evolve({ selected: message.failedIds, selecting: true })
            : $.model;
      }
    },
    view: (h, { asked, asking, busy, selected, selecting }) => {
      const { addToFolder, cards, folder, view, ...grid } = h.props;
      const picked = new Set(selected);
      const pickedCards = asClient(cards).filter(({ id }) => picked.has(id));
      const favorited = allFavorited(pickedCards);
      const { t } = h.reads.i18n;

      const dialog = () => {
        switch (asked?._tag) {
          case "Tags":
            return BulkTagsDialog(h, {
              key: "tags",
              props: {
                count: selected.length,
                mode: asked.mode,
                open: asking,
                suggestions: suggestedTags(pickedCards),
              },
              onEmit: {
                Close: () => ({ _tag: "Dismissed" }) as const,
                Save: ({ tags }) => ({ _tag: "TypedTags", tags }) as const,
              },
            });
          case "PickFolder":
            return (
              asking &&
              FolderPicker(h, {
                key: "folder",
                props: {
                  count: selected.length,
                  except: asked.mode === "move" ? (folder?.id ?? null) : null,
                  mode: asked.mode,
                },
                onEmit: {
                  Chose: ({ id, name }) =>
                    ({ _tag: "PickedFolder", id, name }) as const,
                  Close: () => ({ _tag: "Dismissed" }) as const,
                },
              })
            );
          case "CardFolders":
            return (
              asking &&
              CardFolders(h, {
                key: `folders:${asked.cardId}`,
                props: {
                  cardId: asked.cardId,
                  folderIds: (cards.find(({ id }) => id === asked.cardId)
                    ?.folderIds ?? []) as string[],
                },
                onEmit: { Close: () => ({ _tag: "Dismissed" }) as const },
              })
            );
          case "EditLink": {
            const url = cards.find(({ id }) => id === asked.cardId)?.url;
            return (
              url &&
              EditLink(h, {
                key: `link:${asked.cardId}`,
                props: { cardId: asked.cardId, open: asking, url },
                onEmit: {
                  Close: () => ({ _tag: "Dismissed" }) as const,
                  Closed: () => undefined,
                },
              })
            );
          }
          case "DeleteForever": {
            const words = t("cards.deleteForeverDialog");
            const count = asked.cardIds.length;
            return Confirmation(h, {
              key: "delete",
              props: {
                cancelLabel: t("common")("cancel"),
                confirmLabel: words("confirm"),
                description: asked.picked
                  ? words("bulkDescription", { count })
                  : words("description"),
                open: asking,
                title: asked.picked
                  ? words("bulkTitle", { count })
                  : words("title"),
              },
              onEmit: {
                Cancel: () => ({ _tag: "Dismissed" }) as const,
                Confirm: () => ({ _tag: "Confirmed" }) as const,
                Closed: () => undefined,
              },
            });
          }
          default:
            return;
        }
      };

      return h.div.class("contents").children(
        h.div
          .class(selecting && "select-none")
          .onMount(
            GridKeys({
              addToFolder: addToFolder !== null,
              allSelectedFavorited: favorited,
              cards,
              hasSelection: selecting && selected.length > 0,
              isSelectionMode: selecting,
              view,
            }).pipe(Mount.map((key) => key))
          )
          .children(
            CardGrid(h, {
              props: {
                ...grid,
                cards,
                folderId: folder?.id ?? null,
                selected,
                selecting,
              },
              onEmit: (event) => event,
            })
          ),
        selecting &&
          BulkActionBar(h, {
            key: "bar",
            props: {
              addToFolder,
              allFavorited: favorited,
              busy,
              count: selected.length,
              folder,
              view,
            },
            onEmit: {
              Acted: ({ action }) => ({ _tag: "BarActed", action }) as const,
              Cancelled: () => ({ _tag: "BarCancelled" }) as const,
            },
          }),
        dialog()
      );
    },
  })
  .pipe(Component.provide(gridCommands));
