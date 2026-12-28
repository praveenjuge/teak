import "./settings.css";
import type * as Html from "effect/ui/html/Html";
import { Dialog, type DialogEvents } from "effect/ui/kit/Dialog";
import type * as View from "effect/ui/View";
import { X } from "vadivam";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "../ui/dialogStyles";
import { Icon } from "../ui/Icon";

type CloseReason = Extract<DialogEvents, { _tag: "RequestedClose" }>["reason"];

/** Marks the field or button that has the focus once the dialog opens. */
export type InitialFocus = View.Part<string, [], never>;

/** The one modal Settings uses: a title, a line about it, and `content`. */
export function settingsDialog<M>(
  h: Html.H<M>,
  p: {
    open: boolean;
    title: string;
    description?: View.Input<M>;
    closeLabel: string;
    /** Presses outside don't close it: it shows something seen only once. */
    keepOpen?: boolean;
  },
  on: { close: (reason: CloseReason) => M; closed?: M },
  content: (initialFocus: InitialFocus) => View.Input<M>
) {
  return Dialog(h, {
    props: { open: p.open, disablePointerDismissal: p.keepOpen ?? false },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: ({ reason }) => on.close(reason),
      Settled: ({ open }) => (open ? undefined : on.closed),
    },
    view: (d) => {
      const portal = d.portal(h.div);
      if (!portal) {
        return h.div.class("no-box");
      }
      const popup = d
        .popup(
          h.div
            .attrs({ "data-no-drop": "", "data-slot": "dialog-content" })
            .class(dialogPopup, "settings-dialog")
        )
        .children(
          h.div
            .class("settings-dialog-header")
            .children(
              d
                .title(
                  h.h2
                    .attr("data-slot", "dialog-title")
                    .class("settings-dialog-title")
                )
                .children(p.title),
              p.description &&
                d
                  .description(
                    h.p
                      .attr("data-slot", "dialog-description")
                      .class("settings-detail")
                  )
                  .children(p.description)
            ),
          content(d.initialFocus),
          d
            .close(
              h.button
                .attrs({
                  "aria-label": p.closeLabel,
                  "data-slot": "dialog-close",
                })
                .class("dialog-close")
            )
            .children(Icon(h, X, { class: "icon-md" }))
        );
      return h.div
        .class("no-box")
        .children(
          portal.children(
            d.backdrop(
              h.div
                .attr("data-slot", "dialog-overlay")
                .class(dialogBackdrop, "backdrop-dark")
            ),
            d.viewport(h.div.class(dialogViewport)).children(popup)
          )
        );
    },
  });
}
