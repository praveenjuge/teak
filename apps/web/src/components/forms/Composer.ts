import { LINK_PASTE_LIMIT } from "@teak/shared/constants";
import { Effect, Layer, Schema, Stream } from "effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { Maximize2 } from "vadivam";
import { Wordmark } from "@/components/ui/brand";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { kbdGroup } from "@/components/ui/parts";
import { onApple } from "@/lib/applePlatform";
import { dataOf } from "@/lib/appStore/store";
import { detached, type StoreService } from "@/lib/appStore/ui";
import { I18n } from "@/lib/i18n";
import {
  ariaKeyShortcut,
  FOCUS_NOTE_KEYS,
  NEW_NOTE_COMPOSER_ATTRIBUTE,
  platformKey,
  SAVE_NOTE_KEYS,
} from "@/lib/keyboardShortcuts";
import { loadedMarkdownTools } from "@/lib/markdownLater";
import { onlineRetry } from "@/lib/onlineRetry";
import { whenIdle } from "@/lib/scoped";
import { ShowError } from "@/lib/toastCommand";
import { MarkdownEditor } from "../text-editor/MarkdownEditor";
import { preloadMarkdownTextEditor } from "../text-editor/richEditorLater";
import { DraftLinks } from "./composerCardLinks";
import {
  accountAtom,
  composerAtom,
  composerShown,
  draftAtom,
  focusHandled,
  savePrompts,
} from "./composerState";
import { type OpenCard, submitDraft } from "./saveNote";

const FocusEditor = Component.lazy("FocusEditor", () =>
  Effect.runPromise(
    Effect.tryPromise(() => import("../text-editor/FocusEditorView")).pipe(
      Effect.retry(onlineRetry),
      Effect.map((module) => module.FocusEditorView)
    )
  )
);
const FocusTip = Component.lazy("ShortcutTip", () =>
  Effect.runPromise(
    Effect.map(
      Effect.tryPromise(() => import("../shortcuts/shortcutTipView")),
      (module) => module.ShortcutTipView
    )
  )
);

const TIP_DELAY_MS = 300;

const Draft = UiAtom.share(draftAtom, { name: "Draft" });
const State = UiAtom.share(composerAtom, { name: "Composer" });
const Account = UiAtom.share(accountAtom, { name: "ComposerAccount" });

const OpenCardSchema = Schema.declare(
  (value: unknown): value is OpenCard => typeof value === "function"
);
const FilesSchema = Schema.declare((value: unknown): value is File[] =>
  Array.isArray(value)
);

export const ComposerProps = Schema.Struct({
  autoFocus: Schema.Boolean,
  /** Opens a card the draft links to, or that already holds its link. */
  onOpenCard: Schema.optional(OpenCardSchema),
});

export const ComposerEvent = UiSchema.TaggedEnum({
  PasteFiles: { files: FilesSchema },
});

const Message = UiSchema.TaggedEnum({
  OnApple: {},
  Shown: {},
  Edited: { markdown: Schema.String },
  Submitted: {},
  TookFocus: {},
  PastedFiles: { files: FilesSchema },
  OpenedCard: { cardId: Schema.String },
  HitLimit: {},
  /** The account or a pasted list of links changed what can be saved. */
  CheckedRoom: {
    full: Schema.Boolean,
    pasteReachedLimit: Schema.Boolean,
    pasting: Schema.Boolean,
  },
  OpenedFocus: {},
  ClosedFocus: {},
  SavedFocus: {},
  PointedAtFocus: {},
  LeftTip: {},
  TipDue: {},
});

/** Runs with the app's Atoms and store, for a Command's layer. */
const withApp = <A, B>(
  run: (
    args: A
  ) => Effect.Effect<B, never, AtomRegistry.AtomRegistry | StoreService>
) =>
  Effect.map(
    Effect.context<AtomRegistry.AtomRegistry | StoreService>(),
    (services) => (args: A) =>
      Effect.provideContext(run(args), services).pipe(Effect.asVoid)
  );

class SubmitDraft extends Command.Service<SubmitDraft>()(
  "composer/SubmitDraft",
  { args: { onOpenCard: Schema.optional(OpenCardSchema) } }
) {
  // Saving carries on when the composer goes, as on leaving the page.
  static readonly layer = this.toLayer(
    withApp(({ onOpenCard }: { onOpenCard?: OpenCard }) =>
      detached(submitDraft(onOpenCard))
    )
  );
}

class ShowUpgrade extends Command.Service<ShowUpgrade>()(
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

class HandleFocus extends Command.Service<HandleFocus>()(
  "composer/HandleFocus",
  { args: {} }
) {
  static readonly layer = this.toLayer(withApp(() => focusHandled));
}

class TellShown extends Command.Service<TellShown>()("composer/TellShown", {
  args: {},
}) {
  static readonly layer = this.toLayer(withApp(() => composerShown));
}

const OpenLinkedCard = Command.make(
  "OpenLinkedCard",
  { args: { cardId: Schema.String, open: OpenCardSchema } },
  ({ cardId, open }) =>
    Effect.as(
      Effect.sync(() => open(cardId)),
      Component.noop
    )
);

/** Loads the tooltip while the pointer rests on its button. */
const WaitForTip = Command.make("WaitForTip", {}, () =>
  Effect.all([Effect.sleep(TIP_DELAY_MS), Effect.promise(FocusTip.preload)], {
    concurrency: "unbounded",
    discard: true,
  }).pipe(Effect.as(Message.TipDue()))
);

/**
 * The editor's code loads on the first click into "Write a note…". Load it,
 * and the fullscreen editor, while the app is idle instead, so a note can
 * still be written after the connection drops.
 */
const Show = Mount.make("Show", {}, () =>
  whenIdle(
    Effect.all(
      [
        Effect.tryPromise(preloadMarkdownTextEditor),
        Effect.tryPromise(FocusEditor.preload),
      ],
      { concurrency: "unbounded" }
    )
  ).pipe(Effect.as(Message.Shown()))
);

/** Says when the account, or a pasted list of links, changes what fits. */
const WatchRoom = Mount.makeStream(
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

/** The box a new note is written in, with its draft, saving and Focus. */
export const Composer = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: Schema.Struct({
    apple: Schema.Boolean,
    /** The draft when Focus opened, which the box keeps while it's covered. */
    behindFocus: Schema.NullOr(Schema.String),
    tip: Schema.NullOr(Schema.Literals(["waiting", "open"])),
    usedFocus: Schema.Boolean,
    /** Said once that the free plan is full, until it has room again. */
    warned: Schema.Boolean,
  }),
  message: Message,
  events: ComposerEvent,
  reads: {
    account: Account,
    draft: Draft,
    i18n: I18n,
    links: DraftLinks,
    state: State,
  },
})
  .make({
    init: () => ({
      apple: false,
      behindFocus: null,
      tip: null,
      usedFocus: false,
      warned: false,
    }),
    update: {
      OnApple: ($) => $.evolve({ apple: true }),
      Shown: ($) => $.run(TellShown.make()),
      Edited: ($, { markdown }) => $.run(Draft.set(markdown)),
      Submitted: ($) =>
        $.run(SubmitDraft.make({ onOpenCard: $.props.onOpenCard })),
      TookFocus: ($) =>
        $.reads.state.focusPending ? $.run(HandleFocus.make()) : $.model,
      PastedFiles: ($, { files }) =>
        $.emit(ComposerEvent.PasteFiles({ files })),
      OpenedCard: ($, { cardId }) =>
        $.props.onOpenCard
          ? $.run(OpenLinkedCard.make({ cardId, open: $.props.onOpenCard }))
          : $.model,
      HitLimit: ($) =>
        $.run(
          ShowError.make({
            message: $.reads.i18n.t("textEditor")("note.tooLarge"),
          })
        ),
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
      OpenedFocus: ($) =>
        $.evolve({ behindFocus: $.reads.draft, tip: null, usedFocus: true }),
      ClosedFocus: ($) => $.evolve({ behindFocus: null }),
      SavedFocus: ($) =>
        $.evolve({ behindFocus: null }).run(
          SubmitDraft.make({ onOpenCard: $.props.onOpenCard })
        ),
      PointedAtFocus: ($) =>
        $.evolve({ tip: "waiting" }).run(WaitForTip.make()),
      LeftTip: ($) => $.evolve({ tip: null }),
      TipDue: ($) =>
        $.model.tip === "waiting" ? $.evolve({ tip: "open" }) : $.model,
    },
    subscriptions: () => [onApple(Message.OnApple())],
    view: (h, { apple, behindFocus, tip, usedFocus }) => {
      const { account, draft, i18n, links, state } = h.reads;
      const t = i18n.t("forms.addCard");
      const canCreate = dataOf(account)?.canCreateCard;
      const hasContent = draft.trim() !== "";
      const placeholder = t(
        canCreate === false ? "upgradePlaceholder" : "placeholder"
      );
      // Read, not followed: the tools' arrival changes nothing until the
      // next keystroke, which picks them up.
      const pasted = loadedMarkdownTools()?.extractLinkList(draft)?.length ?? 0;
      let saveLabel = i18n.t("common")("save");
      if (pasted > LINK_PASTE_LIMIT) {
        saveLabel = t("saveFirstLinks", { count: LINK_PASTE_LIMIT });
      } else if (pasted > 0) {
        saveLabel = t("saveLinks", { count: pasted });
      }
      const keys = (names: readonly string[]) =>
        names.map((name) => platformKey(name, apple));

      const editor = MarkdownEditor(h, {
        props: {
          ariaLabel: i18n.t("textEditor")("note.contentLabel"),
          autoFocus: h.props.autoFocus || state.focusPending,
          blurOnEscape: true,
          cardLinks: links,
          className: hasContent
            ? "h-full min-h-20 flex-1 p-2 pb-12"
            : "h-full min-h-20 flex-1 p-2",
          disabled: false,
          minHeight: "5rem",
          placeholder,
          takesFiles: true,
          takesFullScreen: true,
          takesSave: true,
          value: behindFocus ?? draft,
          variant: "compact",
        },
        onEmit: {
          Changed: ({ markdown }) => Message.Edited({ markdown }),
          FullScreen: () => Message.OpenedFocus(),
          LimitExceeded: () => Message.HitLimit(),
          OpenCard: ({ cardId }) => Message.OpenedCard({ cardId }),
          PasteFiles: ({ files }) => Message.PastedFiles({ files }),
          Save: () => Message.Submitted(),
        },
      });

      const focusButton = h.button
        .attrs({
          "aria-keyshortcuts": ariaKeyShortcut(FOCUS_NOTE_KEYS),
          "aria-label": t("focus"),
          "data-slot": "button",
          id: h.id("focus"),
          type: "button",
        })
        .class(buttonVariants({ size: "sm", variant: "outline" }), "w-8 px-0")
        .on("click", Message.OpenedFocus())
        .on("pointerenter", ({ pointerType }) =>
          pointerType === "touch" ? undefined : Message.PointedAtFocus()
        )
        .on("pointerleave", Message.LeftTip())
        .on("pointerdown", Message.LeftTip())
        .children(Icon(h, Maximize2, { class: "size-4" }));
      const saveButton = h.button
        .attrs({
          "aria-keyshortcuts": ariaKeyShortcut(SAVE_NOTE_KEYS),
          "data-slot": "button",
          type: "submit",
        })
        .class(buttonVariants({ size: "sm" }))
        .children(
          saveLabel,
          kbdGroup(h, keys(SAVE_NOTE_KEYS), {
            class: "max-sm:hidden",
            key: "border-transparent bg-primary-foreground/20 text-primary-foreground",
          })
        );

      return h.div
        .attrs({ [NEW_NOTE_COMPOSER_ATTRIBUTE]: "", "data-slot": "card" })
        .class(
          "group/composer bg-card text-card-foreground focus-within:border-ring focus-within:ring-ring/50 relative flex min-h-36 w-full flex-col gap-6 overflow-hidden rounded-2xl border p-0 shadow-none focus-within:ring-[3px]"
        )
        .on("focusin", Message.TookFocus())
        .onMount(Show())
        .children(
          !hasContent &&
            kbdGroup(h, ["N"], {
              class:
                "pointer-events-none absolute top-3 right-3 group-focus-within/composer:hidden max-sm:hidden pointer-coarse:hidden",
            }),
          h.div
            .attr("data-slot", "card-content")
            .class("h-full p-0")
            .children(
              h.form
                .attr(
                  "data-card-creation-status",
                  canCreate === undefined ? "loading" : "ready"
                )
                .class("relative flex min-h-36 flex-1 flex-col")
                .onMount(
                  WatchRoom({
                    full: canCreate === false,
                    pasteReachedLimit: state.pasteReachedLimit,
                    pasting: state.pasteJobs.length > 0,
                  })
                )
                .on("submit", () => Message.Submitted(), {
                  preventDefault: true,
                })
                .children(
                  editor,
                  h.div
                    .attr("data-editor-avoid", "")
                    .class("absolute right-3 bottom-3 flex justify-end gap-2")
                    .children(hasContent && [focusButton, saveButton])
                )
            ),
          tip === "open" &&
            hasContent &&
            FocusTip(h, {
              props: {
                anchor: h.id("focus"),
                keys: keys(FOCUS_NOTE_KEYS),
                label: t("focus"),
                open: true,
                side: "bottom",
              },
              onEmit: { Close: () => Message.LeftTip() },
            }),
          usedFocus &&
            FocusEditor(h, {
              props: {
                canSave: hasContent,
                cardLinks: links,
                disabled: false,
                open: behindFocus !== null,
                placeholder,
                saveLabel,
                title: t("focus"),
                value: draft,
              },
              onEmit: {
                Changed: ({ markdown }) => Message.Edited({ markdown }),
                Closed: () => undefined,
                LimitExceeded: () => Message.HitLimit(),
                OpenCard: ({ cardId }) => Message.OpenedCard({ cardId }),
                RequestedClose: () => Message.ClosedFocus(),
                Save: () => Message.SavedFocus(),
              },
            })
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        HandleFocus.layer,
        ShowError.layer,
        ShowUpgrade.layer,
        SubmitDraft.layer,
        TellShown.layer
      )
    )
  );

/** An empty library: the composer alone, under Teak's name. */
export const FirstNote = Html.component({
  name: "FirstNote",
  props: ComposerProps,
  model: Schema.Null,
  message: ComposerEvent,
  events: ComposerEvent,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const t = h.reads.i18n.t("forms.emptyState");
    return h.div
      .class("mx-auto flex max-w-xs flex-col items-center gap-5 py-20")
      .children(
        h.div
          .class("flex items-center space-x-2")
          .children(
            Wordmark(h, "pointer-events-none h-5 w-auto shrink-0 select-none"),
            h.span
              .attr("data-slot", "badge")
              .class(
                "bg-background text-foreground inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-xl border px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[color,box-shadow]"
              )
              .children(h.reads.i18n.t("screens.logo")("earlyAccess"))
          ),
        Composer(h, {
          props: h.props,
          onEmit: { PasteFiles: (event) => event },
        }),
        h.div
          .class("space-y-1 text-center")
          .children(
            h.h3.class("font-medium").children(t("title")),
            h.p
              .class("text-muted-foreground text-balance")
              .children(t("description"))
          )
      );
  },
});
