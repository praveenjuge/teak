import "./tags.css";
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
export const fieldClass = "tag-input";

export const tagInputClass = "tag-input-round";
export function tagDialog<M>(
  h: Html.H<M>,
  p: { open: boolean; close: string; title: string; description?: string },
  closeAction: M,
  content: () => View.Input<M>,
  options?: { merge: boolean; closedAction: M }
) {
  const merge = options?.merge;
  const width = options ? "dialog-sm" : "dialog-md";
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
        return h.div.class("no-box").children();
      }
      const header = h.div
        .class("tag-dialog-header", merge && "tag-dialog-header-flush")
        .children(
          d
            .title(h.h2.attr("dir", "auto").class("tag-dialog-title"))
            .children(p.title),
          p.description &&
            d
              .description(
                h.p.attr("dir", "auto").class("tag-dialog-description")
              )
              .children(p.description)
        );
      const close = d
        .close(
          h.button
            .attrs({ "data-slot": "dialog-close", "aria-label": p.close })
            .class("dialog-close")
        )
        .children(Icon(h, X, { class: "icon-md" }));
      const popup = d
        .popup(
          h.div
            .attr("data-slot", "dialog-content")
            .class(
              dialogPopup,
              "tag-dialog",
              width,
              merge ? "tag-dialog-flush" : "tag-dialog-padded"
            )
        )
        .children(header, content(), close);
      const backdrop = d
        .backdrop(
          h.div
            .attr("data-slot", "dialog-overlay")
            .class(dialogBackdrop, "backdrop-dark")
        )
        ?.children();
      return h.div
        .class("no-box")
        .children(
          portal.children(
            backdrop,
            d.viewport(h.div.class(dialogViewport)).children(popup)
          )
        );
    },
  });
}
