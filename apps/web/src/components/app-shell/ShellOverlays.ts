import { Effect, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { recorderAtom } from "@/components/forms/recorder";
import { LibraryShortcuts } from "@/components/shortcuts";
import { onlineRetry } from "@/lib/onlineRetry";
import { SkipToContent } from "./SkipToContent";

const RecordingDialog = Component.lazy("RecordingDialog", () =>
  Effect.runPromise(
    Effect.tryPromise(() => import("../forms/RecordingDialog")).pipe(
      Effect.retry(onlineRetry),
      Effect.map((module) => module.RecordingDialog)
    )
  )
);

const Recording = UiAtom.share(
  Atom.map(recorderAtom, ({ open }) => open),
  { name: "Recording" }
);

const Message = UiSchema.TaggedEnum({ OpenedRecorder: {} });

/** What the app shows over any of its pages, and the first Tab stop. */
export const ShellOverlays = Html.component({
  name: "ShellOverlays",
  /** Whether the recorder was ever open, so it is drawn from then on. */
  model: Schema.Struct({ recorded: Schema.Boolean }),
  message: Message,
  reads: {
    recording: {
      onChange: (open) => (open ? Message.OpenedRecorder() : undefined),
      provider: Recording,
    },
  },
}).make({
  init: () => ({ recorded: false }),
  update: { OpenedRecorder: ($) => $.evolve({ recorded: true }) },
  view: (h, { recorded }) =>
    h.div
      .class("contents")
      .children(
        SkipToContent(h, { key: "skip", props: {} }),
        LibraryShortcuts(h, { key: "shortcuts", props: {} }),
        (recorded || h.reads.recording) &&
          RecordingDialog(h, { key: "recorder", props: {} })
      ),
});
