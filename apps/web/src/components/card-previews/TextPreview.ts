import { Effect, Queue, Schema, Stream } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { toast } from "@/components/ui/toast";
import { currentTranslations, I18n } from "@/lib/i18n";
import { FOCUS_NOTE_KEYS, isFocusNoteKey } from "@/lib/keyboardShortcuts";
import { loadPart } from "@/lib/loadPart";
import { listen } from "@/lib/scoped";
import { ActionButton } from "../card-modal/CardActionButton";
import { MarkdownEditor } from "../text-editor/MarkdownEditor";
import type { CardLinkOptions } from "../text-editor/types";

const FocusEditor = Component.lazy("FocusEditor", () =>
  loadPart(
    () => import("../text-editor/FocusEditorView"),
    (module) => module.FocusEditorView
  )
);

export const EditorCardLinks = Schema.declare(
  (value: unknown): value is CardLinkOptions =>
    typeof value === "object" && value !== null
);

export const textEvents = {
  ChangedContent: { value: Schema.String },
  OpenedCard: { id: Schema.String },
  Saved: {},
};
const Events = UiSchema.TaggedEnum(textEvents);
const Message = UiSchema.TaggedEnum({
  ...textEvents,
  ClosedFocus: {},
  HitLimit: {},
  OpenedFocus: {},
});

class SayTooLarge extends Command.Service<SayTooLarge>()(
  "cards/SayNoteTooLarge",
  {}
) {
  static readonly layer = this.toLayer(
    Effect.map(
      currentTranslations,
      (words) => () =>
        Effect.sync(() => {
          toast.error(words().t("textEditor.note")("tooLarge"));
        })
    )
  );
}

/** ⌘E opens the note full screen from anywhere in its own dialog. */
const WatchFocusKey = Mount.makeStream(
  "WatchFocusKey",
  { args: { active: Schema.Boolean } },
  (note: HTMLElement, first, changes) =>
    Stream.callback<typeof Message.cases.OpenedFocus.Type>((queue) =>
      Effect.gen(function* () {
        let { active } = first;
        yield* listen<Document, KeyboardEvent>(
          note.ownerDocument,
          "keydown",
          (event) => {
            const dialog = note.closest("[role='dialog']");
            if (
              !active ||
              event.defaultPrevented ||
              event.isComposing ||
              !isFocusNoteKey(event) ||
              document.querySelector("[role='menu'][data-open]") ||
              // Beside the library, the key may be the library's. With the
              // focus nowhere, as while the card opens, it is the note's.
              (dialog &&
                event.target !== note.ownerDocument.body &&
                !(
                  event.target instanceof Node && dialog.contains(event.target)
                ))
            ) {
              return;
            }
            event.preventDefault();
            Queue.offerUnsafe(queue, Message.OpenedFocus());
          }
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            active = next.active;
          })
        );
      })
    )
);

/** An open note, edited in place or over the whole screen. */
export const TextPreview = Html.component({
  name: "TextPreview",
  props: Schema.Struct({
    cardLinks: Schema.optional(EditorCardLinks),
    readOnly: Schema.Boolean,
    value: Schema.String,
  }),
  model: Schema.Struct({
    /** What the note under the full-screen editor shows meanwhile. */
    behindFocus: Schema.NullOr(Schema.String),
    usedFocus: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  reads: { i18n: I18n },
})
  .make({
    init: () => ({ behindFocus: null, usedFocus: false }),
    update: ($, event) => {
      switch (event._tag) {
        case "OpenedFocus":
          return $.props.readOnly || $.model.behindFocus !== null
            ? $.model
            : { behindFocus: $.props.value, usedFocus: true };
        case "ClosedFocus":
          return $.evolve({ behindFocus: null });
        case "HitLimit":
          return $.run(SayTooLarge.make());
        default:
          return $.emit(event);
      }
    },
    view: (h, { behindFocus, usedFocus }) => {
      const { cardLinks, readOnly, value } = h.props;
      const { t } = h.reads.i18n;
      const note = t("textEditor.note");
      const words = t("cardPreviews.text");
      return (
        h.div
          // On a wide screen the note fills most of the stage. On a phone, where
          // the details stack under it, it is only as tall as its text (with
          // room to tap), so a one-line note doesn't push Notes and Tags off
          // the screen.
          .class(
            "group/text-preview relative h-full max-md:[--teak-note-min-height:6rem]"
          )
          .onMount(WatchFocusKey({ active: !readOnly && behindFocus === null }))
          .children(
            !readOnly &&
              ActionButton(h, {
                key: "focus",
                onEmit: () => Message.OpenedFocus(),
                props: {
                  className:
                    "text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 absolute top-2 right-2 z-10 inline-flex size-8 items-center justify-center rounded-md outline-none transition-all focus-visible:ring-[3px] [&_svg]:size-4",
                  id: "focus",
                  label: words("focus"),
                  shortcut: FOCUS_NOTE_KEYS,
                  side: "left",
                },
              }),
            MarkdownEditor(h, {
              key: "editor",
              onEmit: {
                Changed: ({ markdown }) =>
                  Message.ChangedContent({ value: markdown }),
                FullScreen: () => Message.OpenedFocus(),
                LimitExceeded: () => Message.HitLimit(),
                OpenCard: ({ cardId }) => Message.OpenedCard({ id: cardId }),
                PasteFiles: () => undefined,
                Save: () => Message.Saved(),
              },
              props: {
                ariaLabel: note("contentLabel"),
                autoFocus: false,
                blurOnEscape: false,
                cardLinks,
                // Room for the focus button, so a long first line doesn't run
                // under it.
                className: readOnly ? "h-full" : "h-full pr-9",
                disabled: readOnly,
                minHeight: "var(--teak-note-min-height, 55vh)",
                placeholder: words("placeholder"),
                takesFiles: false,
                takesFullScreen: !readOnly,
                takesSave: true,
                value: behindFocus ?? value,
                variant: "modal",
              },
            }),
            usedFocus &&
              FocusEditor(h, {
                key: "full-screen",
                onEmit: {
                  Changed: ({ markdown }) =>
                    Message.ChangedContent({ value: markdown }),
                  Closed: () => undefined,
                  LimitExceeded: () => Message.HitLimit(),
                  OpenCard: ({ cardId }) => Message.OpenedCard({ id: cardId }),
                  RequestedClose: () => Message.ClosedFocus(),
                  Save: () => Message.Saved(),
                },
                props: {
                  canSave: true,
                  cardLinks,
                  disabled: false,
                  open: behindFocus !== null,
                  placeholder: note("placeholder"),
                  title: words("focus"),
                  value,
                },
              })
          )
      );
    },
  })
  .pipe(Component.provide(SayTooLarge.layer));
