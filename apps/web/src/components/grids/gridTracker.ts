import { Effect, Queue, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { gridDirection } from "@/lib/gridKeys";
import { nextCardIndex } from "@/lib/gridNavigation";
import {
  inNextFrame,
  listen,
  observeIntersection,
  observeResize,
} from "@/lib/scoped";
import { cardElement, cardElements, cardIdOf } from "../cards/cardElement";
import { rememberedGrid, rememberGrid } from "./gridMemory";
import { windowAround } from "./masonryWindow";

export const KEY_ATTRIBUTE = "data-masonry-key";

/** The grid's size, and the part of it to render, in its own pixels. */
export const Frame = Schema.Struct({
  from: Schema.Number,
  rtl: Schema.Boolean,
  to: Schema.Number,
  width: Schema.Number,
});

/** Cards' measured heights, for the column width they were measured at. */
export const Heights = Schema.Struct({
  byKey: Schema.ReadonlyMap(Schema.String, Schema.Number),
  width: Schema.Number,
});

export const GridReport = UiSchema.TaggedEnum({
  Framed: { frame: Frame },
  Measured: { heights: Heights },
  Focused: { cardId: Schema.String },
  /** The last card is on screen, or a key went past it. */
  RanOut: {},
});

const frameOf = (grid: HTMLElement): typeof Frame.Type => {
  const box = grid.getBoundingClientRect();
  return {
    ...windowAround(-box.top, window.innerHeight),
    rtl: getComputedStyle(grid).direction === "rtl",
    width: grid.clientWidth,
  };
};

const sameFrame = (a: typeof Frame.Type | null, b: typeof Frame.Type) =>
  a?.width === b.width && a.rtl === b.rtl && a.from === b.from && a.to === b.to;

/** How long the grid takes to settle in a new width. */
const REFLOW_MS = 600;

/** Moves the focus to a card, and the page only as far as it must. */
export const focusCard = (element: HTMLElement) => {
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: "nearest" });
};

/**
 * Follows the grid in the page: its width, the part on screen, the height of
 * every card as it renders, and which card has the focus. It moves the focus
 * itself for the arrows, J and K, and when the focused card goes away.
 */
export const TrackGrid = Mount.makeStream(
  "TrackGrid",
  {
    args: {
      /** The card that takes the focus if the focused one goes. */
      active: Schema.NullOr(Schema.String),
      columnWidth: Schema.Number,
      /** The list the grid shows, to find it again as it was. */
      listKey: Schema.String,
      /** The card open beside the library, which stays in view. */
      openId: Schema.NullOr(Schema.String),
      shown: Schema.Array(Schema.String),
      visible: Schema.Number,
    },
  },
  (grid: HTMLElement, args, changes) =>
    Stream.callback<typeof GridReport.Type>((queue) =>
      Effect.gen(function* () {
        const send = (report: typeof GridReport.Type) => {
          Queue.offerUnsafe(queue, report);
        };

        let frame: typeof Frame.Type | null = null;
        const follow = () => {
          if (grid.clientWidth === 0) {
            return;
          }
          const next = frameOf(grid);
          if (!sameFrame(frame, next)) {
            frame = next;
            send(GridReport.Framed({ frame: next }));
          }
        };

        let heights: typeof Heights.Type = rememberedGrid(args.listKey)
          ?.heights ?? { byKey: new Map(), width: 0 };
        // A new column width wraps text anew, so every card counts again.
        const measure = (cells: Iterable<Element>, width: number) => {
          const held = heights.width === width ? heights.byKey : null;
          let next: Map<string, number> | null = null;
          for (const cell of cells) {
            const key = cell.getAttribute(KEY_ATTRIBUTE);
            const { height } = cell.getBoundingClientRect();
            if (
              key !== null &&
              height > 0 &&
              (next ?? held)?.get(key) !== height
            ) {
              next ??= new Map(held);
              next.set(key, height);
            }
          }
          if (next) {
            heights = { byKey: next, width };
            send(GridReport.Measured({ heights }));
          }
        };
        const cells = new ResizeObserver((entries) => {
          if (heights.width > 0) {
            measure(
              entries.map((entry) => entry.target),
              heights.width
            );
          }
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => cells.disconnect()));

        let { listKey, visible } = args;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (frame) {
              rememberGrid(listKey, { frame, heights, visible });
            }
          })
        );

        // The grid changes its columns as a card opens beside it and closes, and
        // settles over a few renders. Keep that card in view through them.
        let followed = args.openId;
        let open = args.openId;
        let openWidth = args.columnWidth;
        let followUntil = open === null ? 0 : performance.now() + REFLOW_MS;
        const keepInView = (openId: string | null, columnWidth: number) => {
          if (openId !== open || (open && columnWidth !== openWidth)) {
            followed = openId ?? followed;
            followUntil = performance.now() + REFLOW_MS;
          }
          open = openId;
          openWidth = columnWidth;
          if (followed !== null && performance.now() < followUntil) {
            cardElement(grid, followed)?.scrollIntoView({ block: "nearest" });
          }
        };

        let focused: string | null = null;
        let holdsFocus = false;
        const onFocusIn = ({ target }: FocusEvent) => {
          holdsFocus = target instanceof Node && grid.contains(target);
          const cardId = holdsFocus ? cardIdOf(target as Element) : undefined;
          if (cardId && cardId !== focused) {
            focused = cardId;
            send(GridReport.Focused({ cardId }));
          }
        };
        const onPointerDown = ({ target }: PointerEvent) => {
          holdsFocus &&= target instanceof Node && grid.contains(target);
        };
        const onKeyDown = (event: KeyboardEvent) => {
          const direction = gridDirection(event);
          const target = event.target as HTMLElement;
          if (!(direction && cardIdOf(target)) || event.defaultPrevented) {
            return;
          }
          event.preventDefault();
          const cards = [...cardElements(grid).values()];
          const index = cards.indexOf(target);
          const next = nextCardIndex(
            cards.map((card) => card.getBoundingClientRect()),
            index,
            direction
          );
          const card = cards[next];
          if (card && next !== index) {
            focusCard(card);
          } else if (direction === "down" || direction === "next") {
            send(GridReport.RanOut());
          }
        };

        const inFrame = yield* inNextFrame(follow);
        yield* listen(window, "scroll", inFrame, { passive: true });
        yield* listen(window, "resize", inFrame);
        yield* observeResize(grid, inFrame);
        yield* listen(document, "focusin", onFocusIn);
        yield* listen(document, "pointerdown", onPointerDown);
        yield* listen(grid, "keydown", onKeyDown);
        follow();

        yield* Stream.runForEach(
          changes,
          ({ active, columnWidth, openId, ...list }) =>
            Effect.sync(() => {
              ({ listKey, visible } = list);
              if (columnWidth > 0) {
                for (const cell of grid.children) {
                  cells.observe(cell);
                }
                measure(grid.children, columnWidth);
              }
              keepInView(openId, columnWidth);
              if (active !== null && active !== focused) {
                focused = active;
                const left =
                  document.activeElement === null ||
                  document.activeElement === document.body;
                const element =
                  holdsFocus && left ? cardElement(grid, active) : null;
                if (element) {
                  focusCard(element);
                }
              }
            })
        ).pipe(Effect.forkScoped);
      })
    )
);

/**
 * Reports each time the end of the cards is near the screen, and again after
 * its args change while it still is.
 */
export const NearEnd = Mount.makeStream(
  "NearEnd",
  {
    args: {
      loading: Schema.Boolean,
      total: Schema.Number,
      visible: Schema.Number,
    },
  },
  (sentinel: HTMLElement, _args, changes) =>
    Stream.switchMap(changes, () =>
      Stream.callback<typeof GridReport.Type>((queue) =>
        observeIntersection(
          sentinel,
          ({ isIntersecting }) => {
            if (isIntersecting) {
              Queue.offerUnsafe(queue, GridReport.RanOut());
            }
          },
          { rootMargin: "200px 0px" }
        )
      )
    )
);
