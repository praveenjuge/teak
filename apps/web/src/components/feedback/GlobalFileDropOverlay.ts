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
    h.div.class("contents").children(
      h.reads.dragging
        ? h.div
            .attrs({
              "aria-hidden": "true",
              "data-testid": "global-file-drop-overlay",
            })
            .class("pointer-events-none fixed inset-0 z-50")
            .children(
              h.div.class(
                "border-primary/60 absolute inset-2 rounded-xl border-2 border-dashed"
              ),
              h.div
                .class(
                  "bg-primary text-primary-foreground absolute top-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full px-4 py-1.5 text-xs shadow-sm"
                )
                .children(
                  Icon(h, Upload, { class: "size-3.5" }),
                  h.span
                    .class("font-medium")
                    .children(h.reads.i18n.t("feedback.fileDrop")("dropFiles"))
                )
            )
        : null
    ),
});
