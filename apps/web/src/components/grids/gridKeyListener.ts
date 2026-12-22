import { Effect, Queue, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { gridKeyAction, isSelectAllKey } from "@/lib/gridKeys";
import { isOverlayOpen, isTypingTarget } from "@/lib/keyboardShortcuts";
import { listen } from "@/lib/scoped";
import { TileCard } from "../cards/CardTile";
import { cardIdOf } from "../cards/cardElement";

type Action = NonNullable<ReturnType<typeof gridKeyAction>>;
type Kind<T extends Action["type"]> = Extract<Action, { type: T }>;
const literal = <T extends string>() =>
  Schema.declare((value: unknown): value is T => typeof value === "string");

export const GridKey = UiSchema.TaggedEnum({
  Cancelled: {},
  CardKey: { action: literal<Kind<"card">["action"]>(), card: TileCard },
  SelectedAll: {},
  SelectionKey: { action: literal<Kind<"selection">["action"]>() },
});

/**
 * The keys that act on the focused card or on the picked ones. While cards
 * are being picked, ⌘A / Ctrl+A picks every card shown instead of the page's
 * text. `TrackGrid` has the keys that move between cards.
 */
export const GridKeys = Mount.makeStream(
  "GridKeys",
  {
    args: {
      addToFolder: Schema.Boolean,
      allSelectedFavorited: Schema.Boolean,
      cards: Schema.Array(TileCard),
      hasSelection: Schema.Boolean,
      isSelectionMode: Schema.Boolean,
      view: Schema.Literals(["archive", "library", "trash"]),
    },
  },
  (grid: HTMLElement, args, changes) =>
    Stream.callback<typeof GridKey.Type>((queue) =>
      Effect.gen(function* () {
        let { cards, ...context } = args;
        const send = (key: typeof GridKey.Type) => {
          Queue.offerUnsafe(queue, key);
        };

        const onGridKey = (event: KeyboardEvent) => {
          const cardId = cardIdOf(event.target as HTMLElement);
          if (
            !cardId ||
            event.defaultPrevented ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.repeat
          ) {
            return;
          }
          const card = cards.find(({ id }) => id === cardId);
          const action = gridKeyAction(
            event.key.length === 1 ? event.key.toLowerCase() : event.key,
            context,
            card ?? {}
          );
          if (!(action && card) || action.type === "move") {
            return;
          }
          event.preventDefault();
          if (action.type === "selection") {
            send(GridKey.SelectionKey({ action: action.action }));
          } else if (action.type === "cancelSelection") {
            send(GridKey.Cancelled());
          } else if (action.type === "card") {
            send(GridKey.CardKey({ action: action.action, card }));
          }
        };
        const onPageKey = (event: KeyboardEvent) => {
          if (
            !(context.isSelectionMode && isSelectAllKey(event)) ||
            event.defaultPrevented ||
            isTypingTarget(event.target) ||
            isOverlayOpen()
          ) {
            return;
          }
          event.preventDefault();
          window.getSelection()?.removeAllRanges();
          send(GridKey.SelectedAll());
        };

        yield* listen(grid, "keydown", onGridKey);
        yield* listen(document, "keydown", onPageKey);
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            ({ cards, ...context } = next);
          })
        ).pipe(Effect.forkScoped);
      })
    )
);
