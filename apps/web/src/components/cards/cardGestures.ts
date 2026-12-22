import { Effect, Stream } from "effect";
import * as Mount from "effect/ui/Mount";

const HOLD_MS = 500;
const HOLD_TOLERANCE_PX = 10;
const HOVER_DETAIL_DELAY_MS = 120;

interface Point {
  readonly x: number;
  readonly y: number;
}

const once = <A>(millis: number, value: A) =>
  Stream.fromEffect(Effect.as(Effect.sleep(millis), value));

/**
 * Where a finger rested for half a second. A second finger, or a move past
 * the tolerance, is a scroll or a pinch and cancels it.
 */
export const longPress = Mount.makeStream(
  "LongPress",
  {},
  (element: HTMLElement) =>
    Stream.suspend(() => {
      let from: Point | null = null;
      const passive = { passive: true };
      const touches = (type: "touchcancel" | "touchend" | "touchmove") =>
        Stream.fromEventListener<TouchEvent>(element, type, passive);
      const started = Stream.fromEventListener<TouchEvent>(
        element,
        "touchstart",
        passive
      ).pipe(
        Stream.map(({ touches: [touch, second] }) => {
          from =
            touch && !second ? { x: touch.clientX, y: touch.clientY } : null;
          return from;
        })
      );
      const moved = touches("touchmove").pipe(
        Stream.filter(({ touches: [touch, second] }) =>
          Boolean(
            from &&
              (second ||
                !touch ||
                Math.abs(touch.clientX - from.x) > HOLD_TOLERANCE_PX ||
                Math.abs(touch.clientY - from.y) > HOLD_TOLERANCE_PX)
          )
        )
      );
      const ended = Stream.merge(
        moved,
        Stream.merge(touches("touchend"), touches("touchcancel"))
      ).pipe(
        Stream.map(() => {
          from = null;
          return from;
        })
      );
      return Stream.merge(started, ended).pipe(
        Stream.switchMap((point) =>
          point ? once(HOLD_MS, point) : Stream.empty
        )
      );
    })
);

/**
 * How likely the card is to open: `near` once the pointer is over it, `meant`
 * when it rests there, is pressed, or the card takes the focus.
 */
export const openIntent = Mount.makeStream(
  "OpenIntent",
  {},
  (element: HTMLElement) => {
    const on = (type: string) => Stream.fromEventListener(element, type);
    return Stream.merge(
      Stream.map(on("pointerenter"), () => "over" as const),
      Stream.merge(
        Stream.map(on("pointerleave"), () => "out" as const),
        Stream.map(
          Stream.merge(on("focus"), on("pointerdown")),
          () => "meant" as const
        )
      )
    ).pipe(
      Stream.switchMap((state) => {
        if (state === "out") {
          return Stream.empty;
        }
        return state === "meant"
          ? Stream.succeed("meant" as const)
          : Stream.concat(
              Stream.succeed("near" as const),
              once(HOVER_DETAIL_DELAY_MS, "meant" as const)
            );
      })
    );
  }
);
