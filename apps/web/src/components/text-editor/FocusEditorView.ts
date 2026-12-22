import { Queue, Schema, Stream } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as Mount from "effect/ui/Mount";
import * as Subscription from "effect/ui/Subscription";
import * as UiSchema from "effect/ui/UiSchema";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { kbdGroup } from "@/components/ui/parts";
import { I18n } from "@/lib/i18n";
import {
  ariaKeyShortcut,
  isFocusNoteKey,
  platformKey,
  SAVE_NOTE_KEYS,
} from "@/lib/keyboardShortcuts";
import { listen } from "@/lib/scoped";
import { MarkdownEditor } from "./MarkdownEditor";
import type { CardLinkOptions } from "./types";
import { countWords, formatWordCount } from "./wordCount";

export const WORD_COUNT_IDLE_MS = 1000;

const CardLinksSchema = Schema.declare(
  (value: unknown): value is CardLinkOptions =>
    typeof value === "object" && value !== null
);

const Events = UiSchema.TaggedEnum({
  Changed: { markdown: Schema.String },
  /** The dialog has gone, its transition included. */
  Closed: {},
  LimitExceeded: {},
  OpenCard: { cardId: Schema.String },
  RequestedClose: {},
  Save: {},
});

const Message = UiSchema.TaggedEnum({
  Edited: { markdown: Schema.String },
  Given: { value: Schema.String },
  Idled: {},
  MovedOff: {},
  RequestedSave: {},
  Told: { event: Events },
  Toggled: {},
});

/**
 * Keeps Escape in the dialog, for the card's React dialog behind it hears
 * Escape on the document first. What Escape already closed inside (a list
 * over the text) has cancelled it.
 */
const OwnEscape = Mount.makeStream("OwnEscape", {}, (node: HTMLElement) =>
  Stream.callback<null>((queue) =>
    listen(
      node.closest("[data-focus-editor]") ?? node,
      "keydown",
      (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.isComposing) {
          return;
        }
        event.stopPropagation();
        if (!event.defaultPrevented) {
          event.preventDefault();
          Queue.offerUnsafe(queue, null);
        }
      }
    )
  )
);

/** One note over the whole screen; its chrome fades while you type. */
export const FocusEditorView = Html.component({
  name: "FocusEditor",
  props: Schema.Struct({
    canSave: Schema.Boolean,
    cardLinks: Schema.optional(CardLinksSchema),
    disabled: Schema.Boolean,
    open: Schema.Boolean,
    placeholder: Schema.String,
    saveLabel: Schema.optional(Schema.String),
    title: Schema.String,
    value: Schema.String,
  }),
  model: Schema.Struct({
    /** Edits so far, which put off the next word count. */
    edits: Schema.Number,
    isCountShown: Schema.Boolean,
    isTyping: Schema.Boolean,
    typed: Schema.NullOr(Schema.String),
    words: Schema.Number,
  }),
  message: Message,
  events: Events,
  reads: { i18n: I18n },
}).make({
  init: ($) => ({
    edits: 0,
    isCountShown: false,
    isTyping: false,
    typed: null,
    words: $.props.open ? countWords($.props.value) : 0,
  }),
  onPropsChange: (props, previous) => {
    if (props.open !== previous.open) {
      return Message.Toggled();
    }
    return props.open && props.value !== previous.value
      ? Message.Given({ value: props.value })
      : undefined;
  },
  update: {
    Edited: ($, { markdown }) =>
      $.evolve({
        edits: $.model.edits + 1,
        isCountShown: false,
        isTyping: true,
        typed: markdown,
      }).emit(Events.Changed({ markdown })),
    // Text from elsewhere is counted at once, your own once you pause.
    Given: ($, { value }) =>
      value === $.model.typed
        ? $.model
        : $.evolve({ words: countWords(value) }),
    Idled: ($) =>
      $.evolve({ isCountShown: true, words: countWords($.props.value) }),
    MovedOff: ($) => $.evolve({ isTyping: false }),
    RequestedSave: ($) => ($.props.canSave ? $.emit(Events.Save()) : $.model),
    Told: ($, { event }) => $.emit(event),
    Toggled: ($) =>
      $.evolve({
        isCountShown: false,
        isTyping: false,
        typed: null,
        words: $.props.open ? countWords($.props.value) : $.model.words,
      }),
  },
  subscriptions: ($) => [
    Subscription.make("idle", [$.props.open, $.model.edits], ([open]) =>
      open
        ? Stream.tick(WORD_COUNT_IDLE_MS).pipe(
            Stream.drop(1),
            Stream.take(1),
            Stream.as(Message.Idled())
          )
        : Stream.empty
    ),
  ],
  view: (h, model) => {
    const { props } = h;
    const t = h.reads.i18n.t("textEditor");
    const tc = h.reads.i18n.t("common");
    const tell = (event: typeof Events.Type) => Message.Told({ event });
    const requestClose = () => tell(Events.RequestedClose());
    const keys = (names: readonly string[]) =>
      names.map((name) => platformKey(name));
    return Dialog(h, {
      props: { initialFocus: false, open: props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: requestClose,
        Settled: ({ open }) => (open ? undefined : tell(Events.Closed())),
      },
      view: (d) => {
        const button = h.button.attrs({
          type: "button",
          "data-slot": "button",
        });
        const chrome = h.div
          .attrs({
            "data-editor-avoid": "",
            "data-focus-chrome": model.isTyping ? "hidden" : "visible",
          })
          .class(
            "bg-background/90 absolute inset-x-0 top-0 z-20 flex items-center justify-between px-4 py-2 backdrop-blur transition-opacity duration-200 ease-out sm:px-6",
            model.isTyping &&
              "pointer-events-none opacity-0 [&_button]:pointer-events-auto"
          )
          .children(
            d
              .close(
                button
                  .attr("aria-keyshortcuts", "Escape")
                  .class(buttonVariants({ size: "sm", variant: "ghost" }))
              )
              .children(
                tc("close"),
                kbdGroup(h, keys(["Esc"]), { class: "max-sm:hidden" })
              ),
            button
              .attr("aria-keyshortcuts", ariaKeyShortcut(SAVE_NOTE_KEYS))
              .class(buttonVariants({ size: "sm" }))
              .disabled(!props.canSave)
              .on("click", Message.RequestedSave())
              .children(
                props.saveLabel ?? tc("save"),
                kbdGroup(h, keys(SAVE_NOTE_KEYS), {
                  class: "max-sm:hidden",
                  key: "border-transparent bg-primary-foreground/20 text-primary-foreground",
                })
              )
          );
        const editor = MarkdownEditor(h, {
          props: {
            ariaLabel: t("note.contentLabel"),
            autoFocus: true,
            blurOnEscape: false,
            cardLinks: props.cardLinks,
            className:
              "mx-auto h-full w-full max-w-3xl overflow-y-auto px-4 pt-14 pb-16 sm:px-6",
            disabled: props.disabled,
            minHeight: "60vh",
            placeholder: props.placeholder,
            takesFiles: false,
            takesFullScreen: true,
            takesSave: true,
            value: props.value,
            variant: "document",
          },
          onEmit: {
            Changed: ({ markdown }) => Message.Edited({ markdown }),
            FullScreen: requestClose,
            LimitExceeded: () => tell(Events.LimitExceeded()),
            OpenCard: ({ cardId }) => tell(Events.OpenCard({ cardId })),
            PasteFiles: () => undefined,
            Save: () => Message.RequestedSave(),
          },
        });
        const words = h.output
          .attrs({
            "aria-live": "off",
            "data-word-count": model.isCountShown ? "shown" : "hidden",
          })
          .class(
            "text-muted-foreground pointer-events-none absolute right-4 bottom-3 text-xs tabular-nums transition-opacity duration-200 ease-out sm:right-6",
            model.isCountShown ? "opacity-100" : "opacity-0"
          )
          .children(formatWordCount(model.words, t));
        const popup = d
          .popup(
            h.div
              .attrs({ "data-focus-editor": "", "data-slot": "dialog-content" })
              .class(
                "bg-background fixed inset-0 h-dvh w-dvw overscroll-contain outline-none transition-[opacity,scale] duration-200 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
              )
          )
          .on("pointermove", () =>
            model.isTyping ? Message.MovedOff() : undefined
          )
          .on(
            "keydown",
            ({ alt, ctrl, editable, key, meta, shift }) => {
              if (editable) {
                return;
              }
              const event = {
                altKey: alt,
                ctrlKey: ctrl,
                key,
                metaKey: meta,
                shiftKey: shift,
              };
              if (isFocusNoteKey(event)) {
                return requestClose();
              }
              return model.isTyping ? Message.MovedOff() : undefined;
            },
            { preventDefault: false }
          )
          .children(
            d.title(h.h2.class("sr-only")).children(props.title),
            d
              .description(h.p.class("sr-only"))
              .children(t("focus.description")),
            h.div
              .class("relative flex h-dvh w-full flex-col")
              .onMount(OwnEscape().pipe(Mount.map(requestClose)))
              .children(chrome, editor, words)
          );
        return h.div
          .class("contents")
          .children(d.portal(h.div)?.children(popup));
      },
    });
  },
});
