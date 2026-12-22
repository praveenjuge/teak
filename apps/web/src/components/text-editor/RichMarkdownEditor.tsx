import { useHydrated } from "@tanstack/react-router";
import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import type { Editor } from "@tiptap/core";
import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { EffectView } from "@/components/ui/EffectView";
import {
  attachRichEditor,
  type RichEditorOptions,
  type RichEditorReports,
} from "./richEditor";
import type { MarkdownTextEditorProps } from "./types";

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;
const FilesSchema = Schema.declare((value: unknown): value is File[] =>
  Array.isArray(value)
);
const EditorSchema = Schema.declare((value: unknown): value is Editor =>
  isObject(value)
);

/**
 * The element Tiptap edits in. It is never registered: the browser treats it
 * as a plain element, and its events carry what the editor reports, in the
 * same turn as the keystroke, so a dialog that closes on the next key already
 * has the last edit.
 */
const EditorElement = Html.customElement({
  tag: "teak-rich-editor",
  properties: {},
  events: {
    "editor-changed": Schema.Struct({ markdown: Schema.String }),
    "editor-full-screen": Schema.Struct({}),
    "editor-limit-exceeded": Schema.Struct({}),
    "editor-open-card": Schema.Struct({ cardId: Schema.String }),
    "editor-paste-files": Schema.Struct({ files: FilesSchema }),
    "editor-ready": Schema.Struct({ editor: EditorSchema }),
    "editor-save": Schema.Struct({}),
  },
});

const reportsFrom = (node: HTMLElement) => {
  /** Whether the owner took the event: a handler that acts prevents it. */
  const tell = (type: string, detail: object = {}): boolean =>
    !node.dispatchEvent(new CustomEvent(type, { cancelable: true, detail }));
  const reports: RichEditorReports = {
    changed: (markdown) => tell("editor-changed", { markdown }),
    fullScreen: () => tell("editor-full-screen"),
    limitExceeded: () => tell("editor-limit-exceeded"),
    openCard: (cardId) => tell("editor-open-card", { cardId }),
    pasteFiles: (files) => tell("editor-paste-files", { files }),
    save: () => tell("editor-save"),
  };
  return { reports, tell };
};

const OptionsSchema = Schema.declare(
  (value: unknown): value is RichEditorOptions => isObject(value)
);

const AttachEditor = Mount.make(
  "AttachRichEditor",
  { args: { options: OptionsSchema } },
  (node: HTMLElement, { options }, changes) =>
    Effect.gen(function* () {
      const { reports, tell } = reportsFrom(node);
      const { editor, show } = yield* attachRichEditor(node, options, reports);
      tell("editor-ready", { editor });
      yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => show(next.options))
      );
      return Component.noop;
    })
);

const Reported = UiSchema.TaggedEnum({
  Changed: { markdown: Schema.String },
  FullScreen: {},
  LimitExceeded: {},
  OpenCard: { cardId: Schema.String },
  PasteFiles: { files: FilesSchema },
  Ready: { editor: EditorSchema },
  Save: {},
});

export const RichEditorView = Html.component({
  name: "RichMarkdownEditor",
  props: Schema.Struct({
    options: OptionsSchema,
    /** Which of the editor's requests the owner answers. */
    takesFiles: Schema.Boolean,
    takesFullScreen: Schema.Boolean,
    takesSave: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: Reported,
  events: Reported,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { options, takesFiles, takesFullScreen, takesSave } = h.props;
    const taken = { preventDefault: true } as const;
    return h.div.class("block-editor relative w-full").children(
      EditorElement(h)
        .attr("data-preset", "block")
        .class("block-editor-content editorcn-content block")
        .on("editor-changed", ({ markdown }) => Reported.Changed({ markdown }))
        .on("editor-limit-exceeded", () => Reported.LimitExceeded())
        .on("editor-open-card", ({ cardId }) => Reported.OpenCard({ cardId }))
        .on("editor-ready", ({ editor }) => Reported.Ready({ editor }))
        .on(
          "editor-full-screen",
          () => (takesFullScreen ? Reported.FullScreen() : undefined),
          taken
        )
        .on(
          "editor-paste-files",
          ({ files }) =>
            takesFiles ? Reported.PasteFiles({ files }) : undefined,
          taken
        )
        .on(
          "editor-save",
          () => (takesSave ? Reported.Save() : undefined),
          taken
        )
        .onMount(AttachEditor({ options }))
    );
  },
});

export function RichMarkdownEditor({
  onEditorReady,
  ...props
}: MarkdownTextEditorProps & {
  onEditorReady?: (editor: Editor) => void;
}) {
  const t: TeakTranslator<"textEditor"> = useTranslations("textEditor");
  const hydrated = useHydrated();
  if (!hydrated) {
    return null;
  }
  const { cardLinks } = props;
  return (
    <EffectView
      component={RichEditorView}
      onEmit={(event) => {
        switch (event._tag) {
          case "Changed":
            props.onChange(event.markdown);
            break;
          case "FullScreen":
            props.onOpenFullScreen?.();
            break;
          case "LimitExceeded":
            props.onLimitExceeded?.();
            break;
          case "OpenCard":
            cardLinks?.onOpenCard?.(event.cardId);
            break;
          case "PasteFiles":
            props.onPasteFiles?.(event.files);
            break;
          case "Ready":
            onEditorReady?.(event.editor);
            break;
          case "Save":
            props.onSaveShortcut?.();
            break;
          default:
            break;
        }
      }}
      props={{
        options: {
          ariaLabel: props.ariaLabel,
          autoFocus: props.autoFocus,
          blurOnEscape: props.blurOnEscape,
          cardLinks,
          disabled: props.disabled,
          opensCards: Boolean(cardLinks?.onOpenCard),
          placeholder: props.placeholder,
          t,
          value: props.value,
        },
        takesFiles: Boolean(props.onPasteFiles),
        takesFullScreen: Boolean(props.onOpenFullScreen),
        takesSave: Boolean(props.onSaveShortcut),
      }}
    />
  );
}
