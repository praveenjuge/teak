import type * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import type * as View from "effect/ui/View";
import { X } from "vadivam";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
export const fieldClass =
  "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 min-w-0 bg-transparent px-3 text-base md:text-sm flex w-full py-1 transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40";

export const tagInputClass = "h-9 rounded-full border focus-visible:ring-[3px]";
export function tagDialog<M>(
  h: Html.H<M>,
  p: { open: boolean; close: string; title: string; description?: string },
  closeAction: M,
  content: () => View.Input<M>,
  options?: { merge: boolean; closedAction: M }
) {
  const merge = options?.merge;
  const width = options ? "sm:max-w-sm" : "sm:max-w-md";
  const closedAction = options?.closedAction;
  return Dialog(h, {
    props: { open: p.open },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => closeAction,
      Settled: ({ open }) => (open ? undefined : closedAction),
    },
    view: (d) => {
      const portal = d.portal(h.div);
      if (!portal) {
        return h.div.class("contents").children();
      }
      const header = h.div
        .class(
          "gap-2 text-center flex flex-col sm:text-left",
          merge && "px-5 pt-5 pb-3"
        )
        .children(
          d
            .title(
              h.h2
                .attr("dir", "auto")
                .class("pr-8 break-words text-lg/none font-semibold")
            )
            .children(p.title),
          p.description &&
            d
              .description(
                h.p
                  .attr("dir", "auto")
                  .class("break-words text-muted-foreground text-sm")
              )
              .children(p.description)
        );
      const close = d
        .close(
          h.button
            .attrs({ "data-slot": "dialog-close", "aria-label": p.close })
            .class(
              "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring absolute top-3 right-3 flex size-7 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
            )
        )
        .children(Icon(h, X, { class: "size-4" }));
      const popup = d
        .popup(
          h.div
            .attr("data-slot", "dialog-content")
            .class(
              dialogPopup,
              "grid",
              width,
              merge ? "gap-0 overflow-hidden p-0" : "gap-4 p-6"
            )
        )
        .children(header, content(), close);
      const backdrop = d
        .backdrop(
          h.div
            .attr("data-slot", "dialog-overlay")
            .class(dialogBackdrop, "bg-black/50 dark:bg-black/80")
        )
        ?.children();
      return h.div
        .class("contents")
        .children(
          portal.children(
            backdrop,
            d.viewport(h.div.class(dialogViewport)).children(popup)
          )
        );
    },
  });
}
