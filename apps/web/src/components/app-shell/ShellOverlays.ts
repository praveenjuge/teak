import { Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { composerAtom } from "@/components/forms/composerState";
import { recorderAtom } from "@/components/forms/recorder";
import { NewNoteWindow } from "@/components/note-window/loadNewNote";
import { LibraryShortcuts } from "@/components/shortcuts";
import { loadPart } from "@/lib/loadPart";
import { SkipToContent } from "./SkipToContent";

const RecordingDialog = Component.lazy("RecordingDialog", () =>
  loadPart(
    () => import("../forms/RecordingDialog"),
    (module) => module.RecordingDialog
  )
);

const Recording = UiAtom.share(
  Atom.map(recorderAtom, ({ open }) => open),
  { name: "Recording" }
);

const Writing = UiAtom.share(
  Atom.map(composerAtom, ({ open }) => open),
  { name: "Writing" }
);

const Message = UiSchema.TaggedEnum({ OpenedNote: {}, OpenedRecorder: {} });

/** What the app shows over any of its pages, and the first Tab stop. */
export const ShellOverlays = Html.component({
  name: "ShellOverlays",
  /** Which of these was ever open, so it is drawn from then on. */
  model: Schema.Struct({ recorded: Schema.Boolean, wrote: Schema.Boolean }),
  message: Message,
  reads: {
    recording: {
      onChange: (open) => (open ? Message.OpenedRecorder() : undefined),
      provider: Recording,
    },
    writing: {
      onChange: (open) => (open ? Message.OpenedNote() : undefined),
      provider: Writing,
    },
  },
}).make({
  init: () => ({ recorded: false, wrote: false }),
  update: {
    OpenedNote: ($) => $.evolve({ wrote: true }),
    OpenedRecorder: ($) => $.evolve({ recorded: true }),
  },
  view: (h, { recorded, wrote }) =>
    h.div
      .class("no-box")
      .children(
        SkipToContent(h, { key: "skip", props: {} }),
        LibraryShortcuts(h, { key: "shortcuts", props: {} }),
        (recorded || h.reads.recording) &&
          RecordingDialog(h, { key: "recorder", props: {} }),
        (wrote || h.reads.writing) && NewNoteWindow(h, { key: "note" })
      ),
});
