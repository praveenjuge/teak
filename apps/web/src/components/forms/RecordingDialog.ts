import { Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { Download, Square } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import { withApp } from "@/lib/appStore/ui";
import { formatClockTime } from "@/lib/clockTime";
import { I18n } from "@/lib/i18n";
import {
  discardRecording,
  dismissRecorder,
  downloadRecording,
  giveFocusBack,
  recorderDialogAtom,
  retrySaving,
  stopRecording,
} from "./recorder";

const actions = {
  Closed: giveFocusBack,
  Discard: discardRecording,
  Dismiss: dismissRecorder,
  Download: downloadRecording,
  Retry: retrySaving,
  Stop: stopRecording,
};
const Message = UiSchema.TaggedEnum({
  Closed: {},
  Discard: {},
  Dismiss: {},
  Download: {},
  Retry: {},
  Stop: {},
});

class Act extends Command.Service<Act>()("recording/Act", {
  args: {
    action: Schema.Literals([
      "Closed",
      "Discard",
      "Dismiss",
      "Download",
      "Retry",
      "Stop",
    ]),
  },
}) {
  static readonly layer = this.toLayer(
    withApp(({ action }: { action: keyof typeof actions }) => actions[action])
  );
}

const Recorder = UiAtom.share(recorderDialogAtom, { name: "Recorder" });

/** Records from the microphone, and keeps what it recorded until it's saved. */
export const RecordingDialog = Html.component({
  name: "RecordingDialog",
  model: Schema.Null,
  message: Message,
  reads: { i18n: I18n, state: Recorder },
})
  .make({
    init: () => null,
    update: ($, message) => $.run(Act.make({ action: message._tag })),
    view: (h) => {
      const { i18n, state } = h.reads;
      const t = i18n.t("forms.addCardActions");
      const { saving } = state;
      const recording = state.recorder !== null;
      const unsaved = state.unsaved !== null;
      const active = recording || unsaved;
      let status = t("startingMicrophone");
      if (saving) {
        status = t("savingRecordingStatus");
      } else if (state.unsaved?.error) {
        status = state.unsaved.error;
      } else if (recording) {
        status = t("recordingHint");
      }
      return Dialog(h, {
        props: {
          open: state.open,
          disablePointerDismissal: active || saving,
        },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => Message.Dismiss(),
          Settled: ({ open }) => (open ? undefined : Message.Closed()),
        },
        view: (d) => {
          const button = h.button.attr("type", "button");
          const outline = button.class(buttonVariants({ variant: "outline" }));
          const primary = button.class(buttonVariants());
          const buttons = h.div
            .class("flex flex-wrap justify-center gap-2")
            .children(
              outline
                .disabled(!active || saving)
                .on("click", Message.Discard())
                .children(t("discardRecording")),
              unsaved &&
                outline
                  .on("click", Message.Download())
                  .children(Icon(h, Download), t("downloadRecording")),
              unsaved
                ? primary
                    .disabled(saving)
                    .on("click", Message.Retry())
                    .children(i18n.t("common")("tryAgain"))
                : primary
                    .disabled(!recording || saving)
                    .on("click", Message.Stop())
                    .children(Icon(h, Square), t("stopAndSave"))
            );
          const popup = d
            .popup(
              h.div
                .attr("data-slot", "dialog-content")
                .class(
                  dialogPopup,
                  "grid max-w-sm gap-4 p-6 text-center sm:max-w-lg"
                )
            )
            .children(
              d
                .title(h.h2.class("text-lg/none font-semibold"))
                .children(t("recordingTitle")),
              d
                .description(
                  h.p
                    .attr("aria-live", "polite")
                    .class("text-muted-foreground text-sm")
                )
                .children(status),
              h.div
                .class("flex flex-col items-center gap-4 py-3")
                .children(
                  h.div
                    .class("text-primary font-mono text-2xl tabular-nums")
                    .children(formatClockTime(state.elapsed)),
                  buttons
                )
            );
          return h.div
            .class("contents")
            .children(
              d
                .portal(h.div)
                ?.children(
                  d.backdrop(
                    h.div.class(dialogBackdrop, "bg-black/50 dark:bg-black/80")
                  ),
                  d.viewport(h.div.class(dialogViewport)).children(popup)
                )
            );
        },
      });
    },
  })
  .pipe(Component.provide(Act.layer));
