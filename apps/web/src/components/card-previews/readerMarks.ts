import { anchorContext } from "@teak/shared/highlights/anchor";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { toast } from "@/components/ui/toast";
import type { CardHighlight } from "@/hooks/cardHighlights";
import {
  after,
  inNextFrame,
  listen,
  observeResize,
  resource,
} from "@/lib/scoped";
import {
  ACTIVE_HIGHLIGHT_NAME,
  type BodyTextIndex,
  canPaintHighlights,
  clipToBody,
  HIGHLIGHT_NAME,
  indexBodyText,
  type PlacedHighlight,
  paintRanges,
  placeHighlights,
  rangeOfSpan,
  spanOfRange,
  textOffsetAtPoint,
} from "./highlightDom";

/**
 * The attributes on the reader's root `<article>` and on the article's body,
 * whose text is the Markdown as the reader renders it: the header, title and
 * footer sit outside the body, so offsets into its text never count them.
 */
export const ARTICLE_READER_ATTRIBUTE = "data-article-reader";
export const ARTICLE_BODY_ATTRIBUTE = "data-article-body";

const BUTTON_WIDTH = 124;
const BUTTON_HEIGHT = 32;
const FLASH_MS = 200;

/** A box from the reader's own top left corner, so it scrolls with the text. */
export const Box = Schema.Struct({
  height: Schema.Number,
  left: Schema.Number,
  top: Schema.Number,
  width: Schema.Number,
});

export const Span = Schema.Struct({
  end: Schema.Number,
  id: Schema.String,
  start: Schema.Number,
});

/** A selected passage, and where its Highlight button goes. */
export const Selected = Schema.Struct({
  end: Schema.Number,
  left: Schema.Number,
  prefix: Schema.optional(Schema.String),
  quote: Schema.String,
  start: Schema.Number,
  suffix: Schema.optional(Schema.String),
  top: Schema.Number,
});

export const Jump = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
});

export const Mark = UiSchema.TaggedEnum({
  /** The open highlight's place, whenever the text around it moves. */
  Moved: { box: Box },
  /** A press on the text, and the highlight under it. */
  Pressed: {
    hit: Schema.NullOr(Schema.Struct({ box: Box, span: Span })),
    touch: Schema.Boolean,
  },
  SelectedText: { selected: Schema.NullOr(Selected) },
});

const HighlightRows = Schema.declare<readonly CardHighlight[]>(Array.isArray);

// Said once per page: the browser lists highlights but can't paint them.
let unsupportedNoticeShown = false;

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * The reader's highlights in the page. It indexes the body's text, paints the
 * highlights over it, scrolls to one that is asked for, and reports what is
 * selected and pressed. It never changes the text the component renders.
 */
export const ReaderMarks = Mount.makeStream(
  "ReaderMarks",
  {
    args: {
      /** Painted as open. */
      activeId: Schema.NullOr(Schema.String),
      highlights: HighlightRows,
      jump: Schema.NullOr(Jump),
      unsupported: Schema.String,
      /** Changes when the body's text does. */
      version: Schema.String,
    },
  },
  (reader: HTMLElement, first, changes) =>
    Stream.callback<typeof Mark.Type>((queue) =>
      Effect.gen(function* () {
        const body = reader.querySelector<HTMLElement>(
          `[${ARTICLE_BODY_ATTRIBUTE}]`
        );
        if (!body) {
          return;
        }
        const send = (mark: typeof Mark.Type) => {
          Queue.offerUnsafe(queue, mark);
        };
        let args = first;
        let index: BodyTextIndex = indexBodyText(body);
        let placed: PlacedHighlight[] = [];
        let flash: string | null = null;

        const rangeOf = (id: string | null) => {
          const spot = placed.find((item) => item.id === id);
          return spot ? rangeOfSpan(index, spot.start, spot.end) : null;
        };
        const boxOf = (range: Range | null) => {
          if (!range) {
            return null;
          }
          const frame = reader.getBoundingClientRect();
          const { height, left, top, width } = range.getBoundingClientRect();
          return {
            height,
            left: left - frame.left,
            top: top - frame.top,
            width,
          };
        };
        const measure = () => {
          const box = boxOf(rangeOf(args.activeId));
          if (box) {
            send(Mark.Moved({ box }));
          }
        };
        const paintAll = () => {
          const ranges = placed.flatMap(
            (spot) => rangeOfSpan(index, spot.start, spot.end) ?? []
          );
          paintRanges(HIGHLIGHT_NAME, ranges);
          if (
            ranges.length > 0 &&
            !canPaintHighlights() &&
            !unsupportedNoticeShown
          ) {
            unsupportedNoticeShown = true;
            toast(args.unsupported);
          }
        };
        const paintActive = () => {
          const range = rangeOf(flash ?? args.activeId);
          paintRanges(ACTIVE_HIGHLIGHT_NAME, range ? [range] : []);
        };

        const readSelection = () => {
          const selection = window.getSelection();
          const clipped =
            selection && !selection.isCollapsed && selection.rangeCount > 0
              ? clipToBody(selection.getRangeAt(0), body)
              : null;
          const span = clipped ? spanOfRange(index, clipped) : null;
          if (!(clipped && span)) {
            send(Mark.SelectedText({ selected: null }));
            return;
          }
          const rects = clipped.getClientRects();
          const last =
            rects[rects.length - 1] ?? clipped.getBoundingClientRect();
          const frame = reader.getBoundingClientRect();
          const above = last.top - frame.top - BUTTON_HEIGHT - 8;
          send(
            Mark.SelectedText({
              selected: {
                ...span,
                ...anchorContext(index.map.text, span.start, span.end),
                left: Math.min(
                  Math.max(0, last.right - frame.left - BUTTON_WIDTH / 2),
                  Math.max(0, frame.width - BUTTON_WIDTH)
                ),
                top: above < 0 ? last.bottom - frame.top + 8 : above,
              },
            })
          );
        };

        const press = (event: PointerEvent) => {
          const touch = event.pointerType === "touch";
          const offset =
            window.getSelection()?.isCollapsed === false
              ? null
              : textOffsetAtPoint(index, event.clientX, event.clientY);
          const spot =
            offset === null
              ? undefined
              : placed.find(
                  ({ end, start }) => start <= offset && offset < end
                );
          const box = spot ? boxOf(rangeOf(spot.id)) : null;
          send(
            Mark.Pressed({
              hit: spot && box ? { box, span: spot } : null,
              touch,
            })
          );
        };

        const jumpTo = (id: string) => {
          const start = rangeOf(id)?.startContainer;
          const target =
            start instanceof Element ? start : start?.parentElement;
          if (!target) {
            return Effect.void;
          }
          target.scrollIntoView({
            behavior: prefersReducedMotion() ? "auto" : "smooth",
            block: "center",
          });
          flash = id;
          paintActive();
          return after(FLASH_MS, () => {
            flash = null;
            paintActive();
          });
        };

        yield* resource(() => () => {
          paintRanges(HIGHLIGHT_NAME, []);
          paintRanges(ACTIVE_HIGHLIGHT_NAME, []);
        });
        yield* listen(
          document,
          "selectionchange",
          yield* inNextFrame(readSelection)
        );
        yield* listen(body, "pointerup", press);
        yield* observeResize(reader, measure);

        let started = false;
        yield* Stream.runForEach(changes, (next) =>
          Effect.suspend(() => {
            const last = args;
            args = next;
            const reindexed = started && next.version !== last.version;
            if (reindexed) {
              index = indexBodyText(body);
            }
            if (!started || reindexed || next.highlights !== last.highlights) {
              placed = placeHighlights(index.map.text, next.highlights);
              paintAll();
            }
            paintActive();
            measure();
            const { jump } = next;
            const jumped =
              jump !== null &&
              !(
                started &&
                jump.id === last.jump?.id &&
                jump.seq === last.jump.seq
              );
            started = true;
            return jumped ? jumpTo(jump.id) : Effect.void;
          })
        );
      })
    )
);
