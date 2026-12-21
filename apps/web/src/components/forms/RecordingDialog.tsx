import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { Download, Square } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { useDialogReturnFocus } from "@/hooks/useReturnFocus";
import { formatClockTime } from "@/lib/clockTime";

const Action = UiSchema.TaggedEnum({
  Dismiss: {},
  Closed: {},
  Discard: {},
  Download: {},
  Retry: {},
  Stop: {},
});
const Recorder = Html.component({
  name: "RecordingDialog",
  model: Schema.Null,
  props: Schema.Struct({
    open: Schema.Boolean,
    recording: Schema.Boolean,
    submitting: Schema.Boolean,
    unsaved: Schema.Boolean,
    title: Schema.String,
    status: Schema.String,
    elapsed: Schema.String,
    discard: Schema.String,
    download: Schema.String,
    retry: Schema.String,
    stop: Schema.String,
  }),
  message: Action,
  events: Action,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    const active = p.recording || p.unsaved;
    return Dialog(h, {
      props: { open: p.open, disablePointerDismissal: active || p.submitting },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Action.Dismiss(),
        Settled: ({ open }) => (open ? undefined : Action.Closed()),
      },
      view: (d) => {
        const button = h.button.attr("type", "button");
        const outline = button.class(buttonVariants({ variant: "outline" }));
        const primary = button.class(buttonVariants());
        const actions = h.div
          .class("flex flex-wrap justify-center gap-2")
          .children(
            outline
              .disabled(!active || p.submitting)
              .on("click", Action.Discard())
              .children(p.discard),
            p.unsaved &&
              outline
                .on("click", Action.Download())
                .children(Icon(h, Download), p.download),
            p.unsaved
              ? primary
                  .disabled(p.submitting)
                  .on("click", Action.Retry())
                  .children(p.retry)
              : primary
                  .disabled(!p.recording || p.submitting)
                  .on("click", Action.Stop())
                  .children(Icon(h, Square), p.stop)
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
            d.title(h.h2.class("text-lg/none font-semibold")).children(p.title),
            d
              .description(
                h.p
                  .attr("aria-live", "polite")
                  .class("text-muted-foreground text-sm")
              )
              .children(p.status),
            h.div
              .class("flex flex-col items-center gap-4 py-3")
              .children(
                h.div
                  .class("text-primary font-mono text-2xl tabular-nums")
                  .children(p.elapsed),
                actions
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
});

interface RecordingDialogProps {
  elapsed: number;
  error?: string | null;
  onDiscard: () => void;
  onDismiss: () => void;
  onDownload: () => void;
  onRetry: () => void;
  onStop: () => void;
  open: boolean;
  recording: boolean;
  submitting: boolean;
  unsaved: boolean;
}
export function RecordingDialog({
  open,
  recording,
  submitting,
  unsaved,
  error,
  elapsed,
  onDismiss,
  onDiscard,
  onDownload,
  onRetry,
  onStop,
}: RecordingDialogProps) {
  const t = useTranslations("forms.addCardActions");
  const tc = useTranslations("common");
  const restoreFocus = useDialogReturnFocus(open);
  let status = t("startingMicrophone");
  if (submitting) {
    status = t("savingRecordingStatus");
  } else if (error) {
    status = error;
  } else if (recording) {
    status = t("recordingHint");
  }
  const handlers = {
    Dismiss: onDismiss,
    Closed: restoreFocus,
    Discard: onDiscard,
    Download: onDownload,
    Retry: onRetry,
    Stop: onStop,
  };
  return (
    <EffectView
      component={Recorder}
      onEmit={(action) => handlers[action._tag]()}
      props={{
        open,
        recording,
        submitting,
        unsaved,
        title: t("recordingTitle"),
        status,
        elapsed: formatClockTime(elapsed),
        discard: t("discardRecording"),
        download: t("downloadRecording"),
        retry: tc("tryAgain"),
        stop: t("stopAndSave"),
      }}
    />
  );
}
