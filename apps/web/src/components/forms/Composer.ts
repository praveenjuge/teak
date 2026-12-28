import { Effect, Layer, Schema, Stream } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { Wordmark } from "@/components/ui/brand";
import { kbdGroup } from "@/components/ui/parts";
import { dataOf } from "@/lib/appStore/store";
import { withApp } from "@/lib/appStore/ui";
import { I18n } from "@/lib/i18n";
import { NEW_NOTE_COMPOSER_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { roughPlainText } from "@/lib/markdownLater";
import {
  accountAtom,
  composerAtom,
  composerShown,
  draftAtom,
  openNewNote,
  savePrompts,
} from "./composerState";

export const Draft = UiAtom.share(draftAtom, { name: "Draft" });
export const State = UiAtom.share(composerAtom, { name: "Composer" });
export const Account = UiAtom.share(accountAtom, { name: "ComposerAccount" });

const Message = UiSchema.TaggedEnum({
  /** The account or a pasted list of links changed what can be saved. */
  CheckedRoom: {
    full: Schema.Boolean,
    pasteReachedLimit: Schema.Boolean,
    pasting: Schema.Boolean,
  },
  Edited: { text: Schema.String },
  /** The window took over from the box the server drew. */
  LeftBox: {},
  Pressed: {},
  /** The page is live; `writing` when someone is already in the box. */
  Shown: { writing: Schema.Boolean },
});

export class ShowUpgrade extends Command.Service<ShowUpgrade>()(
  "composer/ShowUpgrade",
  { args: {} }
) {
  static readonly layer = this.toLayer(
    withApp(() =>
      Effect.map(savePrompts, ({ showUpgradeToast }) =>
        showUpgradeToast(undefined, { placement: "composer_toast" })
      )
    )
  );
}

export class TellShown extends Command.Service<TellShown>()(
  "composer/TellShown",
  { args: {} }
) {
  static readonly layer = this.toLayer(withApp(() => composerShown));
}

export class OpenNote extends Command.Service<OpenNote>()("composer/OpenNote", {
  args: {},
}) {
  static readonly layer = this.toLayer(withApp(() => openNewNote));
}

export const Show = Mount.make("Show", {}, (card: HTMLElement) =>
  // What was typed before the page was live is reported right after this
  // mounts. The stored draft joins it then, or that report would replace it.
  Effect.sleep(0).pipe(
    Effect.andThen(
      Effect.sync(() =>
        Message.Shown({
          writing: card.contains(card.ownerDocument.activeElement),
        })
      )
    )
  )
);

/** Says when the account, or a pasted list of links, changes what fits. */
export const WatchRoom = Mount.makeStream(
  "WatchRoom",
  {
    args: {
      full: Schema.Boolean,
      pasteReachedLimit: Schema.Boolean,
      pasting: Schema.Boolean,
    },
  },
  (_node: HTMLElement, _first, changes) =>
    Stream.map(changes, (room) => Message.CheckedRoom(room))
);

/**
 * The library's first card: a press opens the window a new note is written
 * in, and a draft that wasn't saved waits here.
 */
export const Composer = Html.component({
  name: "Composer",
  model: Schema.Struct({
    /**
     * False while the card is still the text box the server drew. That one
     * takes what is typed before the page is live, until the window has it.
     */
    live: Schema.Boolean,
    /** Said once that the free plan is full, until it has room again. */
    warned: Schema.Boolean,
  }),
  message: Message,
  reads: { account: Account, draft: Draft, i18n: I18n, state: State },
})
  .make({
    init: () => ({ live: false, warned: false }),
    update: {
      CheckedRoom: ($, { full, pasteReachedLimit, pasting }) => {
        if (!full) {
          return $.evolve({ warned: false });
        }
        if ($.model.warned || pasting) {
          return $.model;
        }
        const next = $.evolve({ warned: true });
        // The paste's own notification has already said so.
        return pasteReachedLimit ? next : next.run(ShowUpgrade.make());
      },
      Edited: ($, { text }) => $.run(Draft.set(text)),
      LeftBox: ($) => $.evolve({ live: true }),
      Pressed: ($) => $.run(OpenNote.make()),
      Shown: ($, { writing }) =>
        writing
          ? $.run(TellShown.make(), OpenNote.make())
          : $.evolve({ live: true }).run(TellShown.make()),
    },
    view: (h, { live }) => {
      const { account, draft, i18n, state } = h.reads;
      const t = i18n.t("forms.addCard");
      const canCreate = dataOf(account)?.canCreateCard;
      const placeholder = t(
        canCreate === false ? "upgradePlaceholder" : "placeholder"
      );
      const text = roughPlainText(draft);
      const box = () =>
        h.textarea
          .key("box")
          .attrs({
            "aria-label": i18n.t("textEditor")("note.contentLabel"),
            "data-editor-fallback": "",
            placeholder,
            spellcheck: "true",
          })
          .class("composer-box")
          .value(draft)
          .on("input", ({ value }) => Message.Edited({ text: value }))
          .on("blur", Message.LeftBox());
      const card = () =>
        h.button
          .key("open")
          .attrs({
            "aria-haspopup": "dialog",
            "aria-keyshortcuts": "N",
            "aria-label": t("newNote"),
            type: "button",
          })
          .class("composer-open", !text && "muted")
          .on("click", Message.Pressed())
          .children(
            h.span
              .attr("dir", "auto")
              .class("composer-text")
              .children(text || placeholder),
            text !== "" && h.span.class("composer-draft").children(t("draft"))
          );
      return h.div
        .attrs({
          [NEW_NOTE_COMPOSER_ATTRIBUTE]: "",
          "data-card-creation-status":
            canCreate === undefined ? "loading" : "ready",
          "data-slot": "card",
        })
        .class("composer")
        .onMount(Show())
        .children(
          text === "" && kbdGroup(h, ["N"], { class: "composer-shortcut" }),
          h.div
            .key("content")
            .class("composer-content")
            .onMount(
              WatchRoom({
                full: canCreate === false,
                pasteReachedLimit: state.pasteReachedLimit,
                pasting: state.pasteJobs.length > 0,
              })
            )
            .children(live ? card() : box())
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(OpenNote.layer, ShowUpgrade.layer, TellShown.layer)
    )
  );

/** An empty library: the first card alone, under Teak's name. */
export const FirstNote = Html.component({
  name: "FirstNote",
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const t = h.reads.i18n.t("forms.emptyState");
    return h.div
      .class("first-note")
      .children(
        h.div
          .class("row-spaced")
          .children(
            Wordmark(h, "wordmark-sm"),
            h.span
              .attr("data-slot", "badge")
              .class("status-badge")
              .children(h.reads.i18n.t("screens.logo")("earlyAccess"))
          ),
        Composer(h, {}),
        h.div
          .class("first-note-text")
          .children(
            h.h3.class("medium").children(t("title")),
            h.p.class("muted balance").children(t("description"))
          )
      );
  },
});
