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
import { keepScroll, layOutFirst, restoreScroll } from "./firstLayout";
import { columnWidthIn } from "./gridColumns";
import { KEY_ATTRIBUTE, makeGridGlide } from "./gridGlide";
import { rememberedGrid, rememberGrid } from "./gridMemory";
import { windowAround } from "./masonryWindow";

/** The grid's size, and the part of it to render, in its own pixels. */
export const Frame = Schema.Struct({
  /**
   * In a new width, the card that stays at this height on the screen: the
   * part to render is the one around its new place.
   */
  anchor: Schema.NullOr(
    Schema.Struct({
      key: Schema.String,
      top: Schema.Number,
      viewport: Schema.Number,
    })
  ),
  from: Schema.Number,
  rtl: Schema.Boolean,
  to: Schema.Number,
  width: Schema.Number,
});

/** Cards' heights at this column width. */
export const Heights = Schema.Struct({
  byKey: Schema.ReadonlyMap(Schema.String, Schema.Number),
  /**
   * Those whose height is from another width. It's close, and holds their
   * place until they are measured again.
   */
  stale: Schema.ReadonlySet(Schema.String),
  width: Schema.Number,
});

export const GridReport = UiSchema.TaggedEnum({
  /** With the heights that go with a new width, so both change in one render. */
  Framed: { frame: Frame, heights: Schema.NullOr(Heights) },
  Measured: { heights: Heights },
  Focused: { cardId: Schema.String },
  /** The last card is on screen, or a key went past it. */
  RanOut: {},
});

const frameOf = (grid: HTMLElement): typeof Frame.Type => {
  const box = grid.getBoundingClientRect();
  return {
    anchor: null,
    ...windowAround(-box.top, window.innerHeight),
    rtl: getComputedStyle(grid).direction === "rtl",
    width: grid.clientWidth,
  };
};

const sameFrame = (a: typeof Frame.Type | null, b: typeof Frame.Type) =>
  a?.width === b.width && a.rtl === b.rtl && a.from === b.from && a.to === b.to;

/** How long the grid takes to settle in a new width. */
const REFLOW_MS = 600;
/** The longest the grid waits for its width to stop changing. */
const RESIZE_WAIT_MS = 400;

/** Whether something beside the grid, such as the sidebar, is changing width. */
const widthSliding = () =>
  document
    .getAnimations()
    .some(
      (animation) =>
        animation instanceof CSSTransition &&
        animation.transitionProperty === "width" &&
        animation.playState === "running"
    );
/** The room a card open beside the library takes (theme.css). */
const roomForCard = () =>
  getComputedStyle(document.documentElement).getPropertyValue(
    "--teak-content-right"
  );
/** Column widths whose heights are kept: closing a card goes back to one. */
const KEPT_WIDTHS = 3;

/**
 * A cell's height in the browser's own 64ths of a pixel. While the cell
 * glides it reads as a hair more or less, enough to send cards to other
 * columns.
 */
const heightOf = (cell: Element) =>
  Math.round(cell.getBoundingClientRect().height * 64) / 64;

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
      /** The width of the grid that `columnWidth` is for. */
      gridWidth: Schema.Number,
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

        // Drawn before the grid had a width: its cards are placed right away.
        if (args.columnWidth === 0) {
          yield* Effect.acquireRelease(
            Effect.sync(() => layOutFirst(grid)),
            (end) => Effect.sync(end)
          );
        }
        // A grid the app drew has no page script left to scroll it back, so
        // this is the first moment the load can.
        yield* Effect.sync(() => restoreScroll());

        const glide = makeGridGlide(grid);
        let frame: typeof Frame.Type | null = null;
        let heights: typeof Heights.Type = rememberedGrid(args.listKey)
          ?.heights ?? { byKey: new Map(), stale: new Set(), width: 0 };
        const keptHeights = new Map<number, typeof Heights.Type>();
        /** The width the grid went to, until it renders in it. */
        let resizing: { hold: string | null; width: number } | null = null;

        let { openId: open } = args;
        let { listKey, visible } = args;
        /** The card that was open last, whose tile stays put as it closes. */
        let lastOpen = args.openId;
        let focused: string | null = null;

        const changedHeights = (measured: Iterable<Element>) => {
          const byKey = new Map(heights.byKey);
          const stale = new Set(heights.stale);
          let changed = false;
          for (const cell of measured) {
            const key = cell.getAttribute(KEY_ATTRIBUTE);
            const height = heightOf(cell);
            if (key !== null && height > 0) {
              changed =
                stale.delete(key) || byKey.get(key) !== height || changed;
              byKey.set(key, height);
            }
          }
          return changed ? { byKey, stale, width: heights.width } : null;
        };
        const measure = (measured: Iterable<Element>) => {
          const next = changedHeights(measured);
          if (next) {
            heights = next;
            send(GridReport.Measured({ heights }));
          }
        };

        /** The heights in another column width, tried out on the cards here. */
        const heightsAt = (columnWidth: number) => {
          keptHeights.delete(heights.width);
          keptHeights.set(heights.width, heights);
          const [oldest] = keptHeights.keys();
          if (keptHeights.size > KEPT_WIDTHS && oldest !== undefined) {
            keptHeights.delete(oldest);
          }
          const kept = keptHeights.get(columnWidth);
          heights = {
            byKey: new Map([...heights.byKey, ...(kept?.byKey ?? [])]),
            stale: new Set(
              [...heights.byKey.keys()]
                .filter((key) => !kept?.byKey.has(key))
                .concat([...(kept?.stale ?? [])])
            ),
            width: columnWidth,
          };
          if (!frame) {
            // `layOutFirst` has them at this width.
            heights = changedHeights(grid.children) ?? heights;
            return;
          }
          const placed = [...grid.children].filter(
            (cell): cell is HTMLElement =>
              cell instanceof HTMLElement && cell.style.width !== ""
          );
          const before = placed.map((cell) => cell.style.width);
          for (const cell of placed) {
            cell.style.width = `${columnWidth}px`;
          }
          heights = changedHeights(placed) ?? heights;
          placed.forEach((cell, index) => {
            cell.style.width = before[index] ?? "";
          });
        };

        /** The card to keep in place: the open one if it shows. */
        const cardToHold = () =>
          [open, lastOpen, focused].find(
            (key) => key !== null && glide.topOf(key) !== null
          ) ?? glide.firstSeen();

        /** The room a card had when the grid was last laid out. */
        let cardRoom = roomForCard();
        /** The width seen a frame ago, while it isn't laid out for yet. */
        let changing: { since: number; width: number } | null = null;
        /**
         * The sidebar moves the grid's edge a little in every frame. Laying the
         * cards out for each would wrap their words again and again, so they
         * go with the edge as they are until it stops.
         */
        const stillChanging = (width: number) => {
          const now = performance.now();
          const before = changing;
          changing = { since: before?.since ?? now, width };
          if (
            (before?.width === width && !widthSliding()) ||
            now - changing.since > RESIZE_WAIT_MS
          ) {
            changing = null;
          }
          return changing !== null;
        };

        const follow = () => {
          const width = grid.clientWidth;
          if (width === 0 || width === resizing?.width) {
            return;
          }
          // A card takes its room in one step. Waiting for more would show the
          // old layout cut off at the card's edge.
          if (
            frame &&
            width !== frame.width &&
            cardRoom === roomForCard() &&
            stillChanging(width)
          ) {
            inFrame();
            return;
          }
          const next = frameOf(grid);
          if (width !== frame?.width) {
            cardRoom = roomForCard();
            const columnWidth = columnWidthIn(width);
            if (columnWidth !== heights.width) {
              heightsAt(columnWidth);
            }
            const hold = frame && cardToHold();
            const top = hold === null ? null : glide.topOf(hold);
            resizing = frame && { hold, width };
            frame = {
              ...next,
              anchor:
                hold === null || top === null
                  ? null
                  : { key: hold, top, viewport: window.innerHeight },
            };
            send(GridReport.Framed({ frame, heights }));
            return;
          }
          if (!resizing) {
            glide.see();
          }
          if (!sameFrame(frame, next)) {
            frame = next;
            send(GridReport.Framed({ frame, heights: null }));
          }
        };

        const inFrame = yield* inNextFrame(follow);
        const cells = new ResizeObserver((entries) => {
          if (heights.width > 0 && !resizing) {
            measure(entries.map((entry) => entry.target));
          }
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => cells.disconnect()));

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (frame) {
              rememberGrid(listKey, { frame, heights, visible });
            }
          })
        );

        // The grid settles in a new width over a few renders, and pictures can
        // still change a card's height. The held card stays put through them,
        // unless the person scrolls.
        let held: string | null = null;
        let heldUntil = 0;
        const letGo = () => {
          heldUntil = 0;
        };
        // Stepping to another card brings its tile into view.
        let showUntil = open === null ? 0 : performance.now() + REFLOW_MS;
        const showOpenCard = (openId: string | null) => {
          if (openId !== null && open !== null && openId !== open) {
            showUntil = performance.now() + REFLOW_MS;
          }
          open = openId;
          lastOpen = openId ?? lastOpen;
          if (open !== null && performance.now() < showUntil) {
            cardElement(grid, open)?.scrollIntoView({ block: "nearest" });
          }
        };
        const settle = (gridWidth: number, sameList: boolean) => {
          if (resizing && resizing.width !== gridWidth) {
            return;
          }
          const moved = resizing !== null;
          if (resizing) {
            held = resizing.hold;
            heldUntil = performance.now() + REFLOW_MS;
            resizing = null;
          }
          if (!sameList) {
            glide.reset();
          }
          glide.settle({
            animate: sameList,
            hold: performance.now() < heldUntil ? held : null,
            moved,
          });
        };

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
          // What is pressed may open a card, so this is what stays put.
          if (!resizing) {
            glide.see();
          }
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

        yield* listen(window, "scroll", inFrame, { passive: true });
        yield* listen(window, "resize", inFrame);
        yield* listen(window, "pagehide", keepScroll);
        yield* listen(window, "wheel", letGo, { passive: true });
        yield* listen(window, "touchmove", letGo, { passive: true });
        yield* observeResize(grid, inFrame);
        yield* listen(document, "focusin", onFocusIn);
        yield* listen(document, "pointerdown", onPointerDown);
        yield* listen(grid, "keydown", onKeyDown);
        follow();

        yield* Stream.runForEach(
          changes,
          ({ active, columnWidth, gridWidth, openId, ...list }) =>
            Effect.sync(() => {
              const sameList = list.listKey === listKey;
              ({ listKey, visible } = list);
              if (columnWidth > 0) {
                for (const cell of grid.children) {
                  cells.observe(cell);
                }
                settle(gridWidth, sameList);
                if (columnWidth === heights.width && !resizing) {
                  measure(grid.children);
                }
              }
              showOpenCard(openId);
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
          // A screen ahead, so they are placed before anyone gets there.
          { rootMargin: "100% 0px" }
        )
      )
    )
);
