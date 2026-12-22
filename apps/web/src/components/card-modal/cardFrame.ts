import type * as Html from "effect/ui/html/Html";
import { Dialog, type DialogDismissReason } from "effect/ui/kit/Dialog";
import type * as View from "effect/ui/View";
import { skeleton, spinner } from "@/components/ui/parts";
import { CARD_DIALOG_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { CARD_MODAL_OVERLAY_CLASS } from "./cardModalFrame";

/** The dialog a card opens in, around whatever it shows. */
export const cardFrame = <M>(
  h: Html.H<M>,
  {
    busy = false,
    class: className,
    description,
    id,
    open,
    origin,
    shows,
    title,
  }: {
    busy?: boolean;
    class: string;
    description?: string;
    id: string;
    open: boolean;
    /** Where the dialog grows from, as a CSS `transform-origin`. */
    origin?: string;
    /** What the contents already show, so it isn't read out twice. */
    shows?: "description" | "title";
    title: string;
  },
  on: { close: (reason: DialogDismissReason) => M; closed: () => M },
  children: View.Children<M>
) => {
  const hiddenIf = (hidden: boolean) => (hidden ? "true" : undefined);
  return Dialog(h, {
    // Focus starts on the card itself and, on the way back, goes to its
    // tile, which may not be the one that opened the dialog.
    props: { finalFocus: false, id, initialFocus: false, open },
    onEmit: {
      RequestedClose: ({ reason }) => on.close(reason),
      RequestedOpen: () => undefined,
      Settled: (settled) => (settled.open ? undefined : on.closed()),
    },
    view: (d) =>
      h.div.class("contents").children(
        d.portal(h.div)?.children(
          d
            .backdrop(
              h.div
                .attr("data-slot", "dialog-overlay")
                .class(CARD_MODAL_OVERLAY_CLASS)
            )
            ?.children(),
          d
            .popup(
              h.div
                .attrs({
                  [CARD_DIALOG_ATTRIBUTE]: busy ? undefined : "",
                  "aria-busy": hiddenIf(busy),
                  "data-card-frame": "",
                  "data-slot": "dialog-content",
                })
                .class(className)
                .style({ transformOrigin: origin })
            )
            .children(
              d
                .title(h.h2.class("sr-only"))
                .attr("aria-hidden", hiddenIf(shows === "title"))
                .children(title),
              description !== undefined &&
                d
                  .description(h.p.class("sr-only"))
                  .attr("aria-hidden", hiddenIf(shows === "description"))
                  .children(description),
              ...children
            )
        )
      ),
  });
};

/** What stands in for the card itself while it loads. */
export const stageSkeleton = <M>(h: Html.H<M>, loading: string) => [
  h.div
    .class("flex h-14 shrink-0 items-center px-5")
    .children(skeleton(h, "h-4 w-48")),
  h.div
    .class("grid flex-1 place-items-center py-16")
    .children(spinner(h, loading, "text-muted-foreground size-5")),
];

export const SIDEBAR_CLASS =
  "border-border/60 shrink-0 max-md:border-t md:w-72 md:border-l lg:w-80 xl:w-[21rem]";

/** What stands in for the sidebar while the card loads. */
export const sidebarSkeleton = <M>(h: Html.H<M>) =>
  h.div.class(SIDEBAR_CLASS).children(
    h.div
      .attr("aria-hidden", "true")
      .class("space-y-6 px-5 py-5")
      .children(
        ["w-3/5", "w-[85%]", "w-[45%]"].map((width) =>
          h.div
            .class("space-y-2")
            .children(skeleton(h, "h-3 w-14"), skeleton(h, `h-4 ${width}`))
        )
      )
  );
