import {
  MARKDOWN_CONTENT_MAX_BYTES,
  markdownContentByteLength,
} from "@teak/shared/text/markdown";
import { Effect, Schema, Stream } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import { loadedMarkdownTools, markdownTools } from "@/lib/markdownLater";
import type {
  RichEditor,
  RichEditorOptions,
  RichEditorReports,
} from "./richEditor";
import { loadedRichEditor, richEditor } from "./richEditorLater";
import { escapeOutsideCodeSpans } from "./typedHtmlSpans";
import type { CardLinkOptions } from "./types";

/** Edits the owner may still hand back; see `Given`. */
const MAX_UNANSWERED = 50;

/**
 * Typed HTML escaped as the editor would (`typedHtml.ts`), or, before the
 * Markdown tools have loaded, outside code spans only.
 */
const escapeTypedHtml = (source: string): string => {
  if (!source.includes("<")) {
    return source;
  }
  const tools = loadedMarkdownTools();
  return tools ? tools.escapeTypedHtml(source) : escapeOutsideCodeSpans(source);
};

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;
const FilesSchema = Schema.declare((value: unknown): value is File[] =>
  Array.isArray(value)
);
const CardLinksSchema = Schema.declare(
  (value: unknown): value is CardLinkOptions => isObject(value)
);
const OptionsSchema = Schema.declare(
  (value: unknown): value is RichEditorOptions => isObject(value)
);

/**
 * The element the note is edited in. It is never registered: the browser treats it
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
    "editor-ready": Schema.Struct({}),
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

/** The stand-in, while someone is writing in it. */
const standInInUse = (node: HTMLElement) => {
  const focused = document.activeElement;
  return focused instanceof HTMLTextAreaElement &&
    focused.matches("[data-editor-fallback]") &&
    node.closest("fieldset")?.contains(focused)
    ? focused
    : null;
};

const AttachEditor = Mount.make(
  "AttachRichEditor",
  { args: { options: OptionsSchema } },
  (node: HTMLElement, first, changes) =>
    Effect.gen(function* () {
      const { reports, tell } = reportsFrom(node);
      let { options } = first;
      let editor: RichEditor | undefined;
      yield* Effect.forkScoped(
        Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            options = next.options;
            editor?.show(options);
          })
        )
      );
      // An empty editor looks the same as its stand-in, so let that show
      // before the editor takes the page for a moment.
      if (options.value === "") {
        yield* Effect.yieldNow;
      }
      const { attachRichEditor } = yield* richEditor;
      editor = yield* attachRichEditor(
        node,
        {
          ...options,
          autoFocus: options.autoFocus && standInInUse(node) === null,
        },
        reports
      );
      // What was written while it attached.
      editor.show(options);
      const standIn = standInInUse(node);
      if (standIn) {
        // Shown and focused in this turn, before the stand-in goes, so no
        // keystroke lands on the page between the two.
        node.parentElement?.classList.remove("hidden");
        editor.focusAt(standIn.value, standIn.selectionEnd);
      }
      tell("editor-ready");
      return Component.noop;
    })
);

const FocusStandIn = Mount.make(
  "FocusStandIn",
  { args: { autoFocus: Schema.Boolean } },
  (node: HTMLTextAreaElement, { autoFocus }) =>
    Effect.sync(() => {
      if (autoFocus) {
        node.focus();
      }
      return Component.noop;
    })
);

/** Fetches the tools that escape typed HTML. */
const WarmMarkdownTools = Command.make("WarmMarkdownTools", {}, () =>
  Effect.as(markdownTools, Component.noop)
);

const EditorEvents = UiSchema.TaggedEnum({
  Changed: { markdown: Schema.String },
  FullScreen: {},
  LimitExceeded: {},
  OpenCard: { cardId: Schema.String },
  PasteFiles: { files: FilesSchema },
  Save: {},
});

const Message = UiSchema.TaggedEnum({
  Escaped: {},
  FocusedStandIn: {},
  Given: { value: Schema.String },
  Ready: {},
  Reported: { event: EditorEvents },
  Typed: { text: Schema.String },
});

const StandIn = Html.ref("MarkdownEditor.standIn", "textarea");

/**
 * The Markdown editor with the plain textarea that stands in for it until its
 * code is here. An empty compact editor stays the textarea until it is used.
 */
export const MarkdownEditor = Html.component({
  name: "MarkdownEditor",
  props: Schema.Struct({
    ariaLabel: Schema.optional(Schema.String),
    autoFocus: Schema.Boolean,
    blurOnEscape: Schema.Boolean,
    cardLinks: Schema.optional(CardLinksSchema),
    className: Schema.optional(Schema.String),
    disabled: Schema.Boolean,
    minHeight: Schema.optional(Schema.String),
    placeholder: Schema.optional(Schema.String),
    /** Which of the editor's requests the owner answers. */
    takesFiles: Schema.Boolean,
    takesFullScreen: Schema.Boolean,
    takesSave: Schema.Boolean,
    value: Schema.String,
    variant: Schema.Literals(["compact", "document", "modal"]),
  }),
  model: Schema.Struct({
    /** False for a note that already holds HTML, which stays as it is. */
    escapesHtml: Schema.Boolean,
    ready: Schema.Boolean,
    /** A note whose editor opens at once needs no stand-in. */
    standsIn: Schema.Boolean,
    text: Schema.String,
    unanswered: Schema.Array(Schema.String),
    used: Schema.Boolean,
  }),
  message: Message,
  events: EditorEvents,
  reads: { i18n: I18n },
}).make({
  init: ($) => ({
    escapesHtml: escapeTypedHtml($.props.value) === $.props.value,
    ready: false,
    standsIn: $.props.value === "" || loadedRichEditor() === null,
    text: $.props.value,
    unanswered: [],
    used: false,
  }),
  onPropsChange: (props, previous) =>
    props.value === previous.value
      ? undefined
      : Message.Given({ value: props.value }),
  update: {
    Escaped: ($) => $.run(HtmlCommand.blur(StandIn, () => Component.noop)),
    FocusedStandIn: ($) =>
      $.evolve({ used: true }).run(WarmMarkdownTools.make()),
    // The owner's answer to an edit can arrive after a newer keystroke, and
    // must not undo it.
    Given: ($, { value }) => {
      const answered = $.model.unanswered.lastIndexOf(value);
      return answered >= 0
        ? $.evolve({ unanswered: $.model.unanswered.slice(answered + 1) })
        : $.evolve({ text: value, unanswered: [] });
    },
    Ready: ($) => $.evolve({ ready: true, used: true }),
    Reported: ($, { event }) => $.emit(event),
    Typed: ($, { text }) => {
      const markdown = $.model.escapesHtml ? escapeTypedHtml(text) : text;
      if (markdownContentByteLength(markdown) > MARKDOWN_CONTENT_MAX_BYTES) {
        return $.emit(EditorEvents.LimitExceeded());
      }
      return $.evolve({
        text,
        unanswered: [...$.model.unanswered.slice(-MAX_UNANSWERED), markdown],
      }).emit(EditorEvents.Changed({ markdown }));
    },
  },
  view: (h, model) => {
    const { props } = h;
    const t = h.reads.i18n.t("textEditor");
    const label = props.ariaLabel ?? t("note.ariaLabel");
    const report = (event: typeof EditorEvents.Type) =>
      Message.Reported({ event });
    const taken = { preventDefault: true } as const;
    const wanted =
      props.variant !== "compact" ||
      model.used ||
      props.autoFocus ||
      props.value !== "";

    const standIn = () =>
      h.textarea
        .key("stand-in")
        .ref(StandIn)
        .attrs({
          "aria-label": label,
          autofocus: props.autoFocus ? "" : undefined,
          "data-editor-fallback": "",
          placeholder: props.placeholder ?? t("note.placeholder"),
          spellcheck: "true",
        })
        .class(
          "placeholder:text-muted-foreground block h-full min-h-[var(--teak-editor-min-height,8rem)] w-full resize-none bg-transparent p-1 font-sans leading-[1.65] text-[length:var(--teak-editor-font-size,1rem)] outline-none disabled:cursor-default"
        )
        .disabled(props.disabled)
        .value(model.text)
        .on("input", ({ value }) => Message.Typed({ text: value }))
        .on("focus", Message.FocusedStandIn())
        .on(
          "keydown",
          ({ alt, ctrl, key, meta, shift }) => {
            const command = meta || ctrl;
            if (key === "Escape") {
              return props.blurOnEscape && !(command || alt || shift)
                ? Message.Escaped()
                : undefined;
            }
            if (!command || props.disabled) {
              return;
            }
            if (key === "Enter") {
              return props.takesSave ? report(EditorEvents.Save()) : undefined;
            }
            return key.toLowerCase() === "e" && props.takesFullScreen
              ? report(EditorEvents.FullScreen())
              : undefined;
          },
          taken
        )
        .on(
          "paste",
          ({ files, text }) =>
            props.takesFiles && !text && files.length > 0
              ? report(EditorEvents.PasteFiles({ files: [...files] }))
              : undefined,
          taken
        )
        .onMount(FocusStandIn({ autoFocus: props.autoFocus }));

    const covered = model.standsIn && !model.ready;
    const editor = () =>
      h.div
        .key("editor")
        .class("block-editor relative w-full", covered && "hidden")
        .children(
          EditorElement(h)
            .attr("data-preset", "block")
            .class("block-editor-content editorcn-content block")
            .on("editor-changed", (detail) =>
              report(EditorEvents.Changed(detail))
            )
            .on("editor-limit-exceeded", () =>
              report(EditorEvents.LimitExceeded())
            )
            .on("editor-open-card", (detail) =>
              report(EditorEvents.OpenCard(detail))
            )
            .on("editor-ready", () => Message.Ready())
            .on(
              "editor-full-screen",
              () =>
                props.takesFullScreen
                  ? report(EditorEvents.FullScreen())
                  : undefined,
              taken
            )
            .on(
              "editor-paste-files",
              (detail) =>
                props.takesFiles
                  ? report(EditorEvents.PasteFiles(detail))
                  : undefined,
              taken
            )
            .on(
              "editor-save",
              () => (props.takesSave ? report(EditorEvents.Save()) : undefined),
              taken
            )
            .onMount(
              AttachEditor({
                options: {
                  ariaLabel: props.ariaLabel,
                  autoFocus: props.autoFocus,
                  blurOnEscape: props.blurOnEscape,
                  cardLinks: props.cardLinks,
                  disabled: props.disabled,
                  opensCards: Boolean(props.cardLinks?.onOpenCard),
                  placeholder: props.placeholder,
                  t,
                  value: props.value,
                },
              })
            )
        );

    return h.fieldset
      .attrs({
        "aria-label": t("note.editorLabel", { label }),
        "data-editor-variant": props.variant,
      })
      .class(
        "teak-markdown-editor w-full min-w-0",
        props.variant === "modal" && "h-full",
        props.className
      )
      .style({ "--teak-editor-min-height": props.minHeight })
      .children(covered && standIn(), wanted && editor());
  },
});
