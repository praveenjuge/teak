import { Effect, Queue, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import * as Positioning from "effect/ui/kit/Positioning";

export interface EditorAnchor {
  clientRect?: (() => DOMRect | null) | null;
  dom: HTMLElement;
  /** "table" sits over the top right corner, "selection" over the middle; a function gives the room a menu at the caret may use. */
  placement?:
    | "selection"
    | "table"
    | ((caret: DOMRect, editor: HTMLElement) => Positioning.Rect);
}

// The caret moves when a surrounding scroller moves, even
// though the editor's selection hasn't changed.
function editorPosition(element: HTMLElement, anchor: EditorAnchor) {
  const { placement } = anchor;
  const measure = () => {
    const box = anchor.clientRect?.() ?? anchor.dom.getBoundingClientRect();
    // Plain numbers: two DOMRects count as equal wherever they are, and the
    // element would stay where it was first put.
    const rect = { x: box.x, y: box.y, width: box.width, height: box.height };
    if (placement === "selection") {
      return Positioning.trackArgs(
        {
          anchor: rect,
          positionMethod: "fixed",
          align: "center",
          sideOffset: 8,
          collisionBoundary: {
            x: 0,
            y: 0,
            width: window.innerWidth,
            height: window.innerHeight,
          },
          collisionPadding: 8,
          collisionAvoidance: {
            side: "flip",
            align: "shift",
            fallbackAxisSide: "none",
          },
        },
        { side: "top", anchorSelector: "" }
      );
    }
    return placement === "table"
      ? Positioning.trackArgs(
          {
            anchor: rect,
            align: "end",
            sideOffset: 4,
            topLayer: false,
            collisionAvoidance: {
              side: "none",
              align: "none",
              fallbackAxisSide: "none",
            },
          },
          { side: "top", anchorSelector: "" }
        )
      : Positioning.trackArgs(
          {
            anchor: rect,
            positionMethod: "fixed",
            align: "start",
            sideOffset: 4,
            collisionBoundary: placement?.(box, anchor.dom) ?? {
              x: 0,
              y: 0,
              width: window.innerWidth,
              height: window.innerHeight,
            },
            collisionPadding: { left: 16, right: 16, top: 8, bottom: 8 },
            collisionAvoidance: {
              side: "flip",
              align: "shift",
              fallbackAxisSide: "none",
            },
          },
          { side: "bottom", anchorSelector: "" }
        );
  };
  const resized = Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new ResizeObserver(() =>
          Queue.offerUnsafe(queue, undefined)
        );
        observer.observe(anchor.dom);
        return observer;
      }),
      (observer) => Effect.sync(() => observer.disconnect())
    )
  );
  const changes = Stream.mergeAll(
    [
      resized,
      Stream.fromEventListener(window, "resize"),
      // A window that slides in carries the note along as it opens.
      Stream.fromEventListener<Event>(window, "transitionend", {
        capture: true,
      }).pipe(
        Stream.filter(({ target }) => (target as Node).contains(anchor.dom))
      ),
      Stream.fromEventListener<Event>(window, "scroll", {
        capture: true,
        passive: true,
      }).pipe(
        Stream.filter((event) => !element.contains(event.target as Node))
      ),
    ],
    { concurrency: "unbounded" }
  ).pipe(Stream.map(measure));
  return Positioning.trackPosition(element, measure(), changes);
}

export const EditorAnchorSchema = Schema.declare(
  (value: unknown): value is EditorAnchor =>
    typeof value === "object" && value !== null && "dom" in value
);

/** Keeps an element at its place in the editor while either one moves. */
export const FollowEditor = Mount.make(
  "FollowEditor",
  { args: { anchor: EditorAnchorSchema } },
  (node: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.switchMap(({ anchor }) => editorPosition(node, anchor)),
      Stream.runDrain,
      Effect.as(Component.noop)
    )
);
