import { Effect, Stream } from "effect";
import * as Sortable from "effect/ui/kit/Sortable";
import { listen } from "@/lib/scoped";
import type { HANDLE, ITEM, LIST } from "./stripTracker";

// The strip marks its rows before this code loads, so it spells the names.
Sortable.list satisfies typeof LIST;
Sortable.item satisfies typeof ITEM;
Sortable.handle satisfies typeof HANDLE;

/** Reorders the strip by dragging a card, or its grip with a finger. */
export const trackStrip = (
  list: HTMLElement,
  move: (from: number, to: number) => void
) =>
  Effect.gen(function* () {
    // The card itself has role="button". Enable its drag surface for a mouse,
    // leaving touch gestures outside the grip free to scroll the strip.
    yield* listen(
      list,
      "pointerdown",
      ({ pointerType, target }: PointerEvent) => {
        if (target instanceof Element) {
          target
            .closest(`[${Sortable.item}]`)
            ?.toggleAttribute(
              Sortable.handle,
              pointerType === "mouse" && !target.closest("button,a,input")
            );
        }
      },
      { capture: true }
    );
    let active: Element | null = null;
    const clear = () => {
      active?.removeAttribute("data-dragging");
      active = null;
    };
    yield* Effect.addFinalizer(() => Effect.sync(clear));
    yield* Sortable.trackDrag(list, { orientation: "horizontal" }).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          switch (event._tag) {
            case "Started":
              active = list.children.item(event.from.index);
              active?.setAttribute("data-dragging", "");
              break;
            case "Cancelled":
              clear();
              break;
            case "Dropped":
              clear();
              if (event.from.index !== event.to.index) {
                move(event.from.index, event.to.index);
              }
              break;
            default:
              break;
          }
        })
      ),
      Effect.forkScoped
    );
  });
