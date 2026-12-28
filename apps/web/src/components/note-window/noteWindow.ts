import "./noteWindow.css";
import type * as Html from "effect/ui/html/Html";
import { Dialog, type DialogDismissReason } from "effect/ui/kit/Dialog";
import type * as View from "effect/ui/View";
import { X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { kbdGroup } from "@/components/ui/parts";
import type { Translations } from "@/lib/i18n";
import {
  ariaKeyShortcut,
  platformKey,
  SAVE_NOTE_KEYS,
} from "@/lib/keyboardShortcuts";
import { NOTE_WINDOW_ATTRIBUTE } from "./noteWindowAttribute";

interface NoteWindowOptions<M, R> {
  /** Buttons beside the one that finishes. */
  readonly actions?: View.Children<M, R>[number];
  readonly canFinish: boolean;
  readonly editor: View.Children<M, R>[number];
  /** What the note is filed under, in a column of its own. */
  readonly details?: View.Children<M, R>[number];
  readonly finishLabel: string;
  readonly i18n: Translations;
  readonly onClose: (reason: DialogDismissReason) => M;
  readonly onFinish: M;
  readonly open: boolean;
  readonly title: string;
}

/**
 * The window a note is written in: most of the page, or a sheet on a phone.
 * New notes and saved ones share it, so both look and close the same way.
 */
export const noteWindow = <M, R = never>(
  h: Html.H<M>,
  {
    actions,
    canFinish,
    details,
    editor,
    finishLabel,
    i18n,
    onClose,
    onFinish,
    open,
    title,
  }: NoteWindowOptions<M, R>
) => {
  const button = h.button.attrs({ "data-slot": "button", type: "button" });
  return Dialog(h, {
    props: { open },
    onEmit: {
      RequestedClose: ({ reason }) => onClose(reason),
      RequestedOpen: () => undefined,
      Settled: () => undefined,
    },
    view: (d) =>
      h.div.class("no-box").children(
        d.portal(h.div)?.children(
          d
            .backdrop(
              h.div
                .attr("data-slot", "dialog-overlay")
                .class("note-window-overlay")
            )
            ?.children(),
          d
            .popup(
              h.div
                .attrs({
                  [NOTE_WINDOW_ATTRIBUTE]: "",
                  "data-slot": "dialog-content",
                })
                .class("note-window")
            )
            .children(
              d.title(h.h2.class("visually-hidden")).children(title),
              h.header
                .attr("data-editor-avoid", "")
                .class("note-window-bar")
                .children(
                  d
                    .close(
                      button
                        .attrs({
                          "aria-keyshortcuts": "Escape",
                          "aria-label": i18n.t("common")("close"),
                        })
                        .class(
                          buttonVariants({ size: "sm", variant: "ghost" }),
                          "note-window-close"
                        )
                    )
                    .children(Icon(h, X, { class: "icon-md" })),
                  h.span.class("fill"),
                  actions,
                  button
                    .attr("aria-keyshortcuts", ariaKeyShortcut(SAVE_NOTE_KEYS))
                    .class(buttonVariants({ size: "sm" }))
                    .disabled(!canFinish)
                    .on("click", onFinish)
                    .children(
                      finishLabel,
                      kbdGroup(
                        h,
                        SAVE_NOTE_KEYS.map((key) => platformKey(key)),
                        { class: "wide-only", key: "key-on-primary" }
                      )
                    )
                ),
              h.div
                .class("note-window-body")
                .children(
                  h.div.class("note-window-page").children(editor),
                  details
                )
            )
        )
      ),
  });
};
