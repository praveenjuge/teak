import { Effect, Stream } from "effect";
import * as Sortable from "effect/ui/kit/Sortable";
import type { ReactNode } from "react";
import { GripVertical } from "vadivam";
import { IconSvg } from "@/components/ui/IconSvg";
import { listen } from "@/lib/scoped";
import { stripItemClass } from "./stripItem";

export function SortableItem({
  children,
  id,
}: {
  children: ReactNode;
  id: string;
}) {
  return (
    <li
      className={stripItemClass}
      data-pinned-card-id={id}
      {...{ [Sortable.item]: id }}
    >
      {children}
      <span
        {...{ [Sortable.handle]: "" }}
        aria-hidden
        className="bg-background/90 text-muted-foreground absolute bottom-1 left-1 z-10 hidden size-9 touch-none items-center justify-center rounded-full shadow-xs [@media(any-pointer:coarse)]:flex"
      >
        <IconSvg className="size-4" icon={GripVertical} />
      </span>
    </li>
  );
}

export function trackStrip(
  list: HTMLElement,
  move: (from: number, to: number) => void
) {
  return Effect.gen(function* () {
    list.setAttribute(Sortable.list, "pinned");
    // The card itself has role="button". Enable its drag surface for a mouse,
    // leaving touch gestures outside the grip free to scroll the strip.
    yield* listen(
      list,
      "pointerdown",
      (event: PointerEvent) => {
        const target = event.target;
        if (!(target instanceof Element)) {
          return;
        }
        const row = target.closest(`[${Sortable.item}]`);
        row?.toggleAttribute(
          Sortable.handle,
          event.pointerType === "mouse" && !target.closest("button,a,input")
        );
      },
      { capture: true }
    );
    let active: Element | null = null;
    const clear = () => {
      active?.removeAttribute("data-dragging");
      active = null;
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        clear();
        list.removeAttribute(Sortable.list);
      })
    );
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
              move(event.from.index, event.to.index);
              break;
            default:
              break;
          }
        })
      ),
      Effect.forkScoped
    );
  });
}
