import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import { Upload } from "vadivam";
import { I18n } from "@/lib/i18n";
import { draggingFilesAtom } from "../providers/fileDropZone";
import { Icon } from "../ui/Icon";

const Dragging = UiAtom.share(draggingFilesAtom, { name: "DraggingFiles" });

/** Shown over the whole page while files are dragged onto it. */
export const GlobalFileDropOverlay = Html.component({
  name: "FileDropOverlay",
  model: Schema.Null,
  message: Schema.Never,
  reads: { dragging: Dragging, i18n: I18n },
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.class("no-box").children(
      h.reads.dragging
        ? h.div
            .attrs({
              "aria-hidden": "true",
              "data-testid": "global-file-drop-overlay",
            })
            .class("drop-overlay")
            .children(
              h.div.class("drop-overlay-frame"),
              h.div
                .class("drop-overlay-label")
                .children(
                  Icon(h, Upload, { class: "icon-sm" }),
                  h.span
                    .class("medium")
                    .children(h.reads.i18n.t("feedback.fileDrop")("dropFiles"))
                )
            )
        : null
    ),
});
