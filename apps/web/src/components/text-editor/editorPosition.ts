import { Effect, Queue, Stream } from "effect";
import * as Positioning from "effect/ui/kit/Positioning";

export interface EditorAnchor {
  clientRect?: (() => DOMRect | null) | null;
  dom: HTMLElement;
}

// Tiptap's virtual caret moves when a surrounding scroller moves, even
// though the editor's selection hasn't changed.
export function trackEditorPosition(
  element: HTMLElement,
  anchor: EditorAnchor,
  placement?: "table" | ((rect: DOMRect) => Positioning.Rect)
) {
  const measure = () => {
    const rect = anchor.clientRect?.() ?? anchor.dom.getBoundingClientRect();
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
            topLayer: false,
            align: "start",
            sideOffset: 4,
            collisionBoundary: placement?.(rect) ?? {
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
      Stream.fromEventListener<Event>(window, "scroll", {
        capture: true,
        passive: true,
      }).pipe(
        Stream.filter((event) => !element.contains(event.target as Node))
      ),
    ],
    { concurrency: "unbounded" }
  ).pipe(Stream.map(measure));
  return Positioning.trackPosition(element, measure(), changes).pipe(
    Stream.runDrain,
    Effect.forkScoped
  );
}
