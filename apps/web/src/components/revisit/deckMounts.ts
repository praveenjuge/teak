import { captureEvent } from "@teak/shared/telemetry/analytics";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { listen } from "@/lib/scoped";
import { REVISIT_DECK_ATTRIBUTE } from "./focusRevisitDeck";
import { type RevisitKeyAction, revisitKeyAction } from "./revisitKeys";

export const REVISIT_SWIPE_THRESHOLD = 96;
// A press that moves less than this is still a click.
const CLICK_SLOP = 8;

export const DeckAction = Schema.Literals([
  "archive",
  "details",
  "keep",
  "undo",
]);
export const SwipeHint = Schema.NullOr(Schema.Literals(["archive", "keep"]));

export const Gesture = UiSchema.TaggedEnum({
  Acted: { action: DeckAction },
  Hinted: { hint: SwipeHint },
});
export type Gesture = typeof Gesture.Type;

/** The deck's keys, wherever in it focus is. */
export const DeckKeys = Mount.makeStream(
  "RevisitKeys",
  {
    args: {
      /** The keys that do something now; others are left to the browser. */
      takes: Schema.Array(DeckAction),
    },
  },
  (node: HTMLElement, first, changes) =>
    Stream.callback<Gesture>((queue) =>
      Effect.gen(function* () {
        let { takes } = first;
        const deck = node.closest<HTMLElement>(`[${REVISIT_DECK_ATTRIBUTE}]`);
        yield* listen(deck ?? node, "keydown", (event: KeyboardEvent) => {
          const action: RevisitKeyAction | null = event.defaultPrevented
            ? null
            : revisitKeyAction(event);
          if (action && takes.includes(action)) {
            event.preventDefault();
            Queue.offerUnsafe(queue, Gesture.Acted({ action }));
          }
        });
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            ({ takes } = next);
          })
        );
      })
    )
);

const hintAt = (dx: number): typeof SwipeHint.Type => {
  if (dx <= -REVISIT_SWIPE_THRESHOLD) {
    return "archive";
  }
  return dx >= REVISIT_SWIPE_THRESHOLD ? "keep" : null;
};

/**
 * Drags the card with the pointer, left to archive and right to keep, and
 * opens its details when pressed. The card follows the pointer without a
 * render; the view hears only when letting go would do something else.
 */
export const DragCard = Mount.makeStream(
  "RevisitDrag",
  { args: { disabled: Schema.Boolean } },
  (node: HTMLElement, first, changes) =>
    Stream.callback<Gesture>((queue) =>
      Effect.gen(function* () {
        let { disabled } = first;
        let startX: number | null = null;
        let dragged = false;
        let hint: typeof SwipeHint.Type = null;

        const send = (gesture: Gesture) => {
          Queue.offerUnsafe(queue, gesture);
        };
        const setHint = (next: typeof SwipeHint.Type) => {
          if (next !== hint) {
            hint = next;
            send(Gesture.Hinted({ hint }));
          }
        };
        const drop = () => {
          startX = null;
          node.style.transform = "";
          node.removeAttribute("data-dragging");
          setHint(null);
        };

        yield* listen(node, "pointerdown", (event: PointerEvent) => {
          if (event.button !== 0 || disabled) {
            return;
          }
          dragged = false;
          startX = event.clientX;
          node.setPointerCapture(event.pointerId);
          node.setAttribute("data-dragging", "");
        });
        yield* listen(node, "pointermove", (event: PointerEvent) => {
          if (startX === null) {
            return;
          }
          const dx = event.clientX - startX;
          dragged ||= Math.abs(dx) > CLICK_SLOP;
          node.style.transform = dx
            ? `translateX(${dx}px) rotate(${dx / 40}deg)`
            : "";
          setHint(hintAt(dx));
        });
        yield* listen(node, "pointerup", (event: PointerEvent) => {
          if (startX === null) {
            return;
          }
          const action = hintAt(event.clientX - startX);
          drop();
          if (action) {
            send(Gesture.Acted({ action }));
          }
        });
        yield* listen(node, "pointercancel", drop);
        yield* listen(node, "click", () => {
          if (dragged) {
            dragged = false;
          } else {
            send(Gesture.Acted({ action: "details" }));
          }
        });
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            ({ disabled } = next);
          })
        );
      })
    )
);

/** Reports once the card that was archived or kept has left the screen. */
export const LeaveScreen = Mount.makeStream(
  "RevisitLeave",
  {},
  (node: HTMLElement) =>
    Stream.callback<void>((queue) =>
      listen(node, "animationend", () => {
        Queue.offerUnsafe(queue, undefined);
      })
    )
);

/**
 * Counts each round for analytics: when it starts, and once when it ends,
 * whether every card was decided or the deck was left early.
 */
export const TrackRound = Mount.makeStream(
  "RevisitRound",
  {
    args: {
      archived: Schema.Number,
      done: Schema.Boolean,
      kept: Schema.Number,
      /** The round being dealt from, or null while there is none. */
      round: Schema.NullOr(Schema.Number),
    },
  },
  (_node: HTMLElement, _first, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        let open: { archived: number; kept: number; round: number } | null =
          null;
        let started: number | null = null;
        const finish = (completed: boolean) => {
          if (open) {
            const { archived, kept } = open;
            open = null;
            captureEvent("revisit_finished", { archived, completed, kept });
          }
        };
        yield* Effect.addFinalizer(() => Effect.sync(() => finish(false)));
        yield* Stream.runForEach(changes, ({ archived, done, kept, round }) =>
          Effect.sync(() => {
            if (round !== started) {
              finish(false);
              started = round;
              if (round !== null) {
                captureEvent("revisit_started");
                open = { archived, kept, round };
              }
            }
            if (open) {
              open = { ...open, archived, kept };
            }
            if (done) {
              finish(true);
            }
          })
        );
      })
    )
);
