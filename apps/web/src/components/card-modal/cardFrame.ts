import type * as Html from "effect/ui/html/Html";
import { Dialog, type DialogDismissReason } from "effect/ui/kit/Dialog";
import type * as View from "effect/ui/View";
import { skeleton, spinner } from "@/components/ui/parts";
import {
  CARD_DIALOG_ATTRIBUTE,
  CARD_LAYOUT_ATTRIBUTE,
} from "@/lib/keyboardShortcuts";
import { CARD_MODAL_OVERLAY_CLASS, type CardLayout } from "./cardModalFrame";

/** The dialog a card opens in, around whatever it shows. */
export const cardFrame = <M, R = never>(
  h: Html.H<M>,
  {
    busy = false,
    class: className,
    description,
    id,
    layout,
    open,
    overDeck,
    title,
    titleShows = false,
  }: {
    busy?: boolean;
    class: string;
    description?: string;
    id: string;
    layout: CardLayout;
    open: boolean;
    /** Over a Revisit deck, which waits until the card closes. */
    overDeck: boolean;
    title: string;
    /** The contents already show the title, so it isn't read out twice. */
    titleShows?: boolean;
  },
  close: (reason: DialogDismissReason) => M,
  children: View.Children<M, R>
) => {
  const hiddenIf = (hidden: boolean) => (hidden ? "true" : undefined);
  const beside = layout === "panel" && !overDeck;
  const surface = h.div
    .attrs({
      [CARD_DIALOG_ATTRIBUTE]: busy ? undefined : "",
      "aria-busy": hiddenIf(busy),
      "data-card-frame": "",
      [CARD_LAYOUT_ATTRIBUTE]: layout,
      "data-slot": "dialog-content",
    })
    .class(className);
  return Dialog(h, {
    props: {
      // Beside the library, the card stays open while the library is used.
      disablePointerDismissal: beside,
      // Focus starts on the card itself (beside the library, only when asked
      // to) and, on the way back, goes to its tile, which may not be the one
      // that opened the dialog.
      finalFocus: false,
      id,
      initialFocus: beside,
      modal: !beside,
      open,
    },
    onEmit: {
      RequestedClose: ({ reason }) => close(reason),
      RequestedOpen: () => undefined,
      Settled: () => undefined,
    },
    view: (d) =>
      h.div
        .class("no-box")
        .children(
          d
            .portal(h.div)
            ?.children(
              !beside &&
                d
                  .backdrop(
                    h.div
                      .attr("data-slot", "dialog-overlay")
                      .class(CARD_MODAL_OVERLAY_CLASS)
                  )
                  ?.children(),
              d
                .popup(beside ? d.initialFocus(surface) : surface)
                .children(
                  d
                    .title(h.h2.class("visually-hidden"))
                    .attr("aria-hidden", hiddenIf(titleShows))
                    .children(title),
                  description !== undefined &&
                    d
                      .description(h.p.class("visually-hidden"))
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
    .class("card-stage-skeleton-bar")
    .children(skeleton(h, "skeleton-text-lg")),
  h.div
    .class("card-stage-skeleton")
    .children(spinner(h, loading, "icon-lg muted")),
];

export const SIDEBAR_CLASS = "card-sidebar";

/** What stands in for the sidebar while the card loads. */
export const sidebarSkeleton = <M>(h: Html.H<M>) =>
  h.div.class(SIDEBAR_CLASS).children(
    h.div
      .attr("aria-hidden", "true")
      .class("card-sidebar-skeleton")
      .children(
        [
          "card-skeleton-text-md",
          "card-skeleton-text-lg",
          "card-skeleton-text-sm",
        ].map((width) =>
          h.div
            .class("stack")
            .children(
              skeleton(h, "card-skeleton-label"),
              skeleton(h, `skeleton-text ${width}`)
            )
        )
      )
  );
