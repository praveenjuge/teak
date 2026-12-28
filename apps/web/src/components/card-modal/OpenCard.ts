import { opensOnRead } from "@teak/shared/text/article";
import { parseCardLinkIds } from "@teak/shared/cards/cardLinks";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as Subscription from "effect/ui/Subscription";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { ReaderRequest } from "@/components/card-previews/ArticleReader";
import { articleReaderState } from "@/components/card-previews/articleReaderState";
import { Jump } from "@/components/card-previews/readerMarks";
import {
  CopyCard,
  OpenCardLink,
  RefreshCard,
} from "@/components/cards/cardItemCommands";
import { EditLink } from "@/components/cards/EditLink";
import { CardFolders } from "@/components/folders/CardFolders";
import { claimPaste } from "@/components/providers/fileDropZone";
import type { CardLinkOptions } from "@/components/text-editor/types";
import { Confirmation } from "@/components/ui/Confirmation";
import { dataOf } from "@/lib/appStore/store";
import { cardActionAvailable } from "@/lib/cardActions";
import { cardCopyKind, cardCopyText } from "@/lib/cardCopy";
import type { RunnableCardActionId } from "@/lib/cardRunner";
import { OpenedCard } from "@/lib/cardSchema";
import { type ClientCard, hasFile } from "@/lib/cardTypes";
import { CopyText } from "@/lib/clipboardCommand";
import { I18n } from "@/lib/i18n";
import { isBesidePage } from "@/lib/keyboardShortcuts";
import { lastResult } from "@/lib/lastResult";
import {
  imageFromClipboard,
  isTextEntryTarget,
  linkThumbnailFileProblem,
} from "@/lib/linkThumbnail";
import { EditNoteWindow } from "@/components/note-window/EditNoteWindow";
import { OnPhone } from "@/lib/phoneAtom";
import { focusedElement, giveFocusBack } from "@/lib/returnFocus";
import { listen, resource } from "@/lib/scoped";
import { ShowError } from "@/lib/toastCommand";
import { CardDialog, cardDialogEvents } from "./CardDialog";
import { StageView } from "./CardStage";
import { type CardControl, type Controls, canEditNote } from "./cardControls";
import {
  CardEdits,
  caughtUp,
  NO_EDITS,
  saveEnded,
  saveStarted,
  saveStateOf,
  type TextField,
  textOf,
  unsavedUpdates,
  withEdit,
  withRefused,
} from "./cardEdits";
import { cardModalFrameClass } from "./cardModalFrame";
import {
  type CardModalKeyAction,
  escapeClosesOverTooltip,
  focusPanelField,
} from "./cardModalKeys";
import { emptiedContentNotice } from "./cardModalText";
import {
  Download,
  type ImageSource,
  OpenCardById,
  openCardCommands,
  outcomes,
  ReplaceImage,
  ResetImage,
  RunAction,
  SavePdf,
  SendEdits,
  TellBacklinkOpened,
  TellEmptied,
  TellOpened,
} from "./openCardCommands";
import {
  LinkedCards,
  linkTargets,
  OpenCardDetails,
  searchLinkedCards,
} from "./openCardReads";
import { KeepEdits, keepEditsEvents } from "./keepEdits";
import { refusedEditsAtom } from "./refusedEdits";

const Refused = UiAtom.share(refusedEditsAtom, { name: "RefusedEdits" });

const AUTOSAVE_DELAY_MS = 800;
const SAVED_CONFIRMATION_MS = 2000;
export const SLOW_SAVE_MS = 1000;
const NO_HIGHLIGHTS: never[] = [];

const Direction = Schema.Literals([1, -1]);
const Nested = Schema.Literals(["delete", "folders", "link"]);
const Focused = Schema.NullOr(
  Schema.declare(
    (value: unknown): value is HTMLElement =>
      typeof value === "object" && value !== null && "focus" in value
  )
);

/** Where someone is heading once the card's edits are saved. */
const Leaving = Schema.Struct({
  /** Cards to go on by, back when negative. */
  steps: Schema.Finite,
  to: Schema.NullOr(Schema.Struct({ card: Schema.NullOr(Schema.String) })),
});
type Leaving = typeof Leaving.Type;

type LinkTargets = NonNullable<ReturnType<typeof linkTargets>>;
const Targets = Schema.declare(
  (value: unknown): value is LinkTargets => value instanceof Map
);

const Model = Schema.Struct({
  /** The open card has come, so `card` is it. */
  arrived: Schema.Boolean,
  /** The card shown last, which stays while the dialog closes. */
  card: Schema.NullOr(OpenedCard),
  downloading: Schema.Boolean,
  /** What the panel shows of the note while its window is open over it. */
  editing: Schema.NullOr(Schema.String),
  edits: CardEdits,
  /** The link whose picture is being changed. */
  image: Schema.NullOr(
    Schema.Struct({
      cardId: Schema.String,
      previewUrl: Schema.NullOr(Schema.String),
    })
  ),
  jump: Schema.NullOr(Jump),
  /** A step was asked for, and its card isn't here yet. */
  landing: Schema.Boolean,
  leaving: Schema.NullOr(Leaving),
  nested: Schema.NullOr(Nested),
  /** Counts the cards opened and closed, the same card again included. */
  opening: Schema.Finite,
  reader: Schema.Struct({
    /** A passage is selected or a note is open. */
    busy: Schema.Boolean,
    request: Schema.NullOr(ReaderRequest),
  }),
  refreshing: Schema.Array(Schema.String),
  /** The edits couldn't be saved on leaving, so the next try just leaves. */
  refused: Schema.Boolean,
  returnTo: Focused,
  savingPdfs: Schema.Array(Schema.String),
  slow: Schema.Boolean,
  /** The cards a note links to, once they are read. */
  targets: Schema.NullOr(Targets),
  /** The view picked for this card. */
  view: Schema.NullOr(StageView),
});
type Model = typeof Model.Type;

const NO_REQUEST = { busy: false, request: null };

/** What starts over with each card. */
const freshCard = {
  arrived: false,
  editing: null,
  jump: null,
  landing: false,
  leaving: null,
  nested: null,
  reader: NO_REQUEST,
  refused: false,
  view: null,
};

const Props = Schema.Struct({
  /** Whether "Find similar" can show its cards. */
  canFindSimilar: Schema.Boolean,
  canPickType: Schema.Boolean,
  /** The card as the library has it, until the server's answer. */
  card: Schema.NullOr(OpenedCard),
  cardId: Schema.NullOr(Schema.String),
  id: Schema.String,
  /** Null where no other card can open from here. */
  onOpenCard: Schema.NullOr(OpenCardById),
  open: Schema.Boolean,
  /** Opened over a Revisit deck, where there is no library beside it. */
  overDeck: Schema.Boolean,
  signedIn: Schema.Boolean,
  /** Whether there is a card on either side to go to. */
  steps: Schema.Struct({ next: Schema.Boolean, previous: Schema.Boolean }),
});
type Props = typeof Props.Type;

export const OpenCardEvent = UiSchema.TaggedEnum({
  Close: {},
  FindSimilar: { cardId: Schema.String },
  /** The address names no card. */
  NoSuchCard: {},
  OpenCard: { cardId: Schema.String },
  PickType: { type: Schema.String },
  PickTag: { tag: Schema.String },
  Step: { direction: Direction },
});

export type OpenCardEvent = typeof OpenCardEvent.Type;

const Message = UiSchema.TaggedEnum({
  ...outcomes,
  ...cardDialogEvents,
  ...keepEditsEvents,
  AutosaveDue: {},
  /** The card came, or changed. */
  CardArrived: { missing: Schema.Boolean },
  ConfirmedDelete: {},
  /** The note's window closes, and what is left in it is saved. */
  DoneEditing: {},
  Escaped: {},
  /** The dialog opened, closed, or shows another card. */
  Moved: {},
  NestedClosed: {},
  NestedGone: {},
  LinksArrived: { targets: Targets },
  PastedImage: { file: Schema.instanceOf(File) },
  Refreshed: { cardId: Schema.String },
  RememberedFocus: { from: Focused, nested: Nested },
  SavedShown: {},
  SaveSlow: {},
});

type Message = typeof Message.Type;

const Autosave = Command.make("Autosave", { mode: "switch" }, () =>
  Effect.as(Effect.sleep(AUTOSAVE_DELAY_MS), Message.AutosaveDue())
);

const HideSaved = Command.make("HideSaved", { mode: "switch" }, () =>
  Effect.as(Effect.sleep(SAVED_CONFIRMATION_MS), Message.SavedShown())
);

const RememberFocus = Command.make(
  "RememberFocus",
  { args: { nested: Nested } },
  ({ nested }) =>
    Effect.sync(() =>
      Message.RememberedFocus({ from: focusedElement(), nested })
    )
);

const GiveFocusBack = Command.make(
  "GiveFocusBack",
  { args: { to: Focused } },
  ({ to }) =>
    Effect.sync(() => {
      giveFocusBack(to);
      return Component.noop;
    })
);

const FocusField = Command.make(
  "FocusCardField",
  { args: { field: Schema.Literals(["notes", "tags"]), id: Schema.String } },
  ({ field, id }) =>
    Effect.sync(() => {
      focusPanelField(document.getElementById(id), field);
      return Component.noop;
    })
);

const WatchCard = Mount.makeStream(
  "WatchOpenCard",
  { args: { card: Schema.NullOr(OpenedCard), missing: Schema.Boolean } },
  (_node: HTMLElement, first, changes) =>
    Stream.map(Stream.concat(Stream.succeed(first), changes), ({ missing }) =>
      Message.CardArrived({ missing })
    )
);

/**
 * An open tooltip is a layer above the dialog and takes the first Escape for
 * itself, and the dialog hears none until it is on the page. Window capture
 * runs before every layer's own listener, so here one Escape does what the
 * dialog's own Escape does.
 */
const escapes = (id: string) =>
  Subscription.make("CardEscape", id, () =>
    Stream.callback<typeof Message.cases.Escaped.Type>((queue) =>
      listen(
        window,
        "keydown",
        (event: KeyboardEvent) => {
          const dialog = document.getElementById(id);
          if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.isComposing &&
            (!dialog || escapeClosesOverTooltip(dialog))
          ) {
            event.preventDefault();
            event.stopPropagation();
            Queue.offerUnsafe(queue, Message.Escaped());
          }
        },
        { capture: true }
      )
    )
  );

/** A picture pasted over an open link takes its picture's place. */
const pastedPictures = Subscription.make(
  "PastedPictures",
  Stream.callback<typeof Message.cases.PastedImage.Type>((queue) =>
    resource(() =>
      claimPaste((event) => {
        const frame = document.querySelector("[data-card-frame]");
        // Beside a card, the library takes what is pasted there as a new card.
        const file =
          isTextEntryTarget(event.target) || (frame && isBesidePage(frame))
            ? undefined
            : imageFromClipboard(event.clipboardData);
        if (!file) {
          return false;
        }
        event.preventDefault();
        Queue.offerUnsafe(queue, Message.PastedImage({ file }));
        return true;
      })
    )
  )
);

const slowSave = Subscription.make(
  "SlowSave",
  Stream.fromEffect(Effect.as(Effect.sleep(SLOW_SAVE_MS), Message.SaveSlow()))
);

const hasPicture = (card: ClientCard | null) =>
  card?.type === "link" && !card.isDeleted;

const canRead = (card: ClientCard) => articleReaderState(card).kind !== "none";

const viewOf = (card: ClientCard | null, picked: StageView | null) => {
  if (!(card && canRead(card))) {
    return "preview";
  }
  return (
    picked ?? (opensOnRead(card.linkCategory ?? undefined) ? "read" : "preview")
  );
};

const detailsOf = ({ cardId, open, signedIn }: Props) =>
  (open && signedIn && cardId) || "";

/** The open card: the server's answer, or till then the library's. */
const shownCard = (
  { card, open }: Pick<Props, "card" | "open">,
  details: { readonly card?: ClientCard | null },
  last: ClientCard | null
) => {
  const now = details.card ?? (card?.contentIsExcerpt ? null : card) ?? null;
  return open ? now : (now ?? last);
};

const contentOf = (card: ClientCard | null, edits: CardEdits) =>
  textOf(card, edits, "content") ?? "";

const makeLinks = (
  cardId: string,
  canOpen: boolean,
  targets: LinkTargets | null
): CardLinkOptions => ({
  // The editor reports the card to open; this says that it may.
  onOpenCard: canOpen ? () => undefined : undefined,
  search: searchLinkedCards(cardId),
  targets: targets ?? undefined,
});

/**
 * What a note's editor needs to link to other cards. The same card and
 * targets give the same object, so a redraw doesn't set its editor up again.
 */
const linksFrom = lastResult(makeLinks);

const linkedIds = (card: ClientCard | null, edits: CardEdits) =>
  card?.type === "text"
    ? parseCardLinkIds(contentOf(card, edits)).join(",")
    : "";

/** What takes the card out of the list it was opened from. */
const LEAVES_ITS_LIST: ReadonlySet<RunnableCardActionId> = new Set([
  "deleteForever",
  "moveToTrash",
  "restore",
]);

const without = (ids: readonly string[], id: string) =>
  ids.filter((other) => other !== id);

/**
 * The dialog of the open card: its edits and when they are saved, what its
 * buttons and keys do, and the way on to another card.
 */
export const OpenCard = Html.component({
  name: "OpenCard",
  props: Props,
  model: Model,
  message: Message,
  events: OpenCardEvent,
  reads: {
    details: {
      provider: OpenCardDetails,
      select: (_model, props) => detailsOf(props),
    },
    i18n: I18n,
    linked: {
      onChange: (found) => {
        const targets = linkTargets(dataOf(found));
        return targets ? Message.LinksArrived({ targets }) : undefined;
      },
      provider: LinkedCards,
      select: ({ card, edits }) => linkedIds(card, edits),
    },
    phone: OnPhone,
    refused: Refused,
  },
})
  .make({
    init: (): Model => ({
      ...freshCard,
      card: null,
      downloading: false,
      edits: NO_EDITS,
      image: null,
      opening: 0,
      refreshing: [],
      returnTo: null,
      savingPdfs: [],
      slow: false,
      targets: null,
    }),
    onPropsChange: (next, previous) =>
      next.cardId !== previous.cardId || next.open !== previous.open
        ? Message.Moved()
        : undefined,
    update: ($, message) => {
      const { cardId, id, onOpenCard, open } = $.props;
      const { edits, leaving, reader } = $.model;
      const { t } = $.reads.i18n;
      const card = shownCard($.props, $.reads.details, $.model.card);
      const unsaved = unsavedUpdates(card, edits);
      const view = viewOf(card, $.model.view);

      const emptied = () => {
        const notice = emptiedContentNotice(
          card,
          contentOf(card, edits),
          t("cardModal")
        );
        return notice ? [TellEmptied.make({ message: notice })] : [];
      };
      const send = (toLeave: Leaving | null) =>
        cardId && unsaved.length > 0
          ? $.evolve({
              edits: saveStarted(edits),
              leaving: toLeave ?? leaving,
            }).run(
              SendEdits.make({
                cardId,
                leaving: toLeave ? $.model.opening : null,
                updates: unsaved,
              })
            )
          : $.evolve({});
      /** Goes where someone was heading, now that nothing holds them back. */
      const go = <R>(
        base: Component.Step<Model, Message, OpenCardEvent, R>,
        { steps, to }: Leaving
      ) => {
        const steppedOver = Array.from({ length: Math.abs(steps) }, () =>
          OpenCardEvent.Step({ direction: steps > 0 ? 1 : -1 })
        );
        const there =
          to &&
          (to.card === null
            ? OpenCardEvent.Close()
            : OpenCardEvent.OpenCard({ cardId: to.card }));
        return steppedOver.length > 0 || there
          ? base
              .evolve({ landing: steppedOver.length > 0, leaving: null })
              .run(...emptied())
              .emit(...steppedOver, ...(there ? [there] : []))
          : base.evolve({ leaving: null });
      };
      const leave = (heading: Partial<Leaving>, { backlink = false } = {}) => {
        const told = backlink
          ? [TellBacklinkOpened.make().pipe(Command.asNoop)]
          : [];
        if (leaving) {
          return $.evolve({
            leaving: {
              steps: leaving.steps + (heading.steps ?? 0),
              to: heading.to ?? leaving.to,
            },
          }).run(...told);
        }
        const next = { steps: 0, to: null, ...heading };
        return unsaved.length > 0 && !$.model.refused
          ? send(next).run(...told)
          : go($, next).run(...told);
      };
      const close = () => leave({ to: { card: null } });
      const dismiss = () => (reader.busy ? askReader("dismiss") : close());
      const askReader = (kind: (typeof ReaderRequest.Type)["kind"]) =>
        $.evolve({
          reader: {
            ...reader,
            request: { kind, seq: (reader.request?.seq ?? 0) + 1 },
          },
        });
      const step = (direction: 1 | -1) => leave({ steps: direction });
      const show = (next: StageView) =>
        next === view
          ? $.evolve({ view: next })
          : $.evolve({ jump: null, reader: NO_REQUEST, view: next });

      const edit = (field: TextField, value: string | undefined) =>
        $.evolve({
          edits: withEdit(edits, field, value),
          refused: false,
        }).run(Autosave.make());
      const ask = (nested: typeof Nested.Type) =>
        $.run(RememberFocus.make({ nested }));

      const act = (
        action: RunnableCardActionId,
        change: { nested?: null } = {}
      ) => {
        const next = $.evolve(change);
        if (!(card && cardActionAvailable(action, card))) {
          return next;
        }
        const run = RunAction.make({ action, card });
        // Edits left are saved as the card closes.
        return action === "archive"
          ? next.run(run, ...emptied()).emit(OpenCardEvent.Close())
          : next.run(run);
      };
      const openLink = () => {
        if (!card?.url) {
          return $.model;
        }
        return sanitizeExternalUrl(card.url)
          ? $.run(OpenCardLink.make({ card }).pipe(Command.asNoop))
          : $.run(
              ShowError.make({
                message: t("hooks.cardActions")("unsafeLink"),
              }).pipe(Command.asNoop)
            );
      };
      const download = () =>
        card && hasFile(card) && !$.model.downloading
          ? $.evolve({ downloading: true }).run(
              Download.make({ cardId: card.id })
            )
          : $.model;
      const copy = () => {
        if (!card) {
          return $.model;
        }
        const kind = cardCopyKind(card);
        if (kind === "image") {
          return $.run(CopyCard.make({ card }).pipe(Command.asNoop));
        }
        const text = cardCopyText(card, contentOf(card, edits));
        const words = t("cardModal");
        return text
          ? $.run(
              CopyText.make({
                copied: words(
                  kind === "link" ? "toasts.copiedLink" : "toasts.copiedText"
                ),
                failed: words("toasts.copyFailed"),
                text,
              }).pipe(Command.asNoop)
            )
          : $.model;
      };
      const refresh = () =>
        card && !$.model.refreshing.includes(card.id)
          ? $.evolve({ refreshing: [...$.model.refreshing, card.id] }).run(
              RefreshCard.make({ cardId: card.id }).pipe(
                Command.as(Message.Refreshed({ cardId: card.id }))
              )
            )
          : $.model;
      const savePdf = () =>
        card && !$.model.savingPdfs.includes(card.id)
          ? $.evolve({ savingPdfs: [...$.model.savingPdfs, card.id] }).run(
              SavePdf.make({ cardId: card.id, open: onOpenCard })
            )
          : $.model;
      const replaceImage = (file: File, source: typeof ImageSource.Type) => {
        if (!(card && hasPicture(card)) || $.model.image) {
          return $.model;
        }
        const problem = linkThumbnailFileProblem(file, t("errors"));
        return problem
          ? $.run(ShowError.make({ message: problem }).pipe(Command.asNoop))
          : $.evolve({ image: { cardId: card.id, previewUrl: null } }).run(
              ReplaceImage.make({ cardId: card.id, file, source })
            );
      };
      const editNote = () =>
        card && canEditNote(card)
          ? $.evolve({ editing: contentOf(card, edits) })
          : $.model;
      const doneEditing = () => {
        // An emptied note keeps the text it last saved, and shows it again.
        const told = emptied();
        const saved = send(null);
        return told.length > 0
          ? saved
              .evolve({
                editing: null,
                edits: withEdit(saved.model.edits, "content", undefined),
              })
              .run(...told)
          : saved.evolve({ editing: null });
      };
      const press = (control: CardControl) => {
        switch (control) {
          case "close":
            return close();
          case "copy":
            return copy();
          case "deleteForever":
            return ask("delete");
          case "download":
            return download();
          case "edit":
            return editNote();
          case "folder":
            return ask("folders");
          case "next":
            return step(1);
          case "open":
            return openLink();
          case "pdf":
            return savePdf();
          case "previous":
            return step(-1);
          case "refresh":
            return refresh();
          case "similar":
            return card
              ? $.emit(OpenCardEvent.FindSimilar({ cardId: card.id }))
              : $.model;
          default:
            return act(control);
        }
      };
      const key = (action: CardModalKeyAction, repeat: boolean) => {
        if (!card || $.model.nested) {
          return $.model;
        }
        switch (action) {
          case "previous":
          case "next":
            // A held key waits for each card to come.
            return repeat && (leaving || $.model.landing)
              ? $.model
              : step(action === "next" ? 1 : -1);
          case "addTags":
            return cardActionAvailable("addTags", card)
              ? $.run(FocusField.make({ field: "tags", id }))
              : $.model;
          case "focusNotes":
            return card.isDeleted
              ? $.model
              : $.run(FocusField.make({ field: "notes", id }));
          case "open":
            return card.url && !card.isDeleted ? openLink() : download();
          case "copy":
            return copy();
          case "toggleReader":
            return canRead(card)
              ? show(view === "read" ? "preview" : "read")
              : $.model;
          case "edit":
            return editNote();
          case "highlight":
            return view === "read" ? askReader("highlight") : $.model;
          case "select":
            return $.model;
          default:
            return act(action);
        }
      };

      return Message.match(message, {
        Moved: () => {
          // What was written and not saved goes out as the card is left.
          const left = $.model.card;
          const updates = unsavedUpdates(left, edits);
          const next = $.evolve({
            ...freshCard,
            edits: {
              ...NO_EDITS,
              saving: edits.saving + (left && updates.length > 0 ? 1 : 0),
            },
            opening: $.model.opening + 1,
          });
          return left && updates.length > 0
            ? next.run(
                SendEdits.make({
                  cardId: left.id,
                  leaving: null,
                  updates,
                })
              )
            : next;
        },
        CardArrived: ({ missing }) => {
          if (missing) {
            return $.emit(OpenCardEvent.NoSuchCard());
          }
          if (!(open && card)) {
            return $.model;
          }
          if ($.model.arrived && $.model.card?.id === card.id) {
            return $.evolve({ card, edits: caughtUp(card, edits) });
          }
          // What couldn't be saved before it closed is back, and tried again.
          const kept = (!card.isDeleted && $.reads.refused.get(card.id)) || [];
          return $.evolve({
            arrived: true,
            card,
            edits: caughtUp(card, withRefused(edits, kept)),
          }).run(
            TellOpened.make({ card }).pipe(Command.asNoop),
            ...(kept.length > 0 ? [Autosave.make()] : [])
          );
        },
        LinksArrived: ({ targets }) => $.evolve({ targets }),

        ChangedContent: ({ value }) =>
          card?.isDeleted ? $.model : edit("content", value),
        ChangedNotes: ({ value }) => edit("notes", value),
        ChangedTitle: ({ value }) => edit("metadataTitle", value ?? undefined),
        AutosaveDue: () => (open ? send(null) : $.model),
        LeftNotes: () => send(null),
        LeftTitle: () => send(null),
        LeftPage: () => send(null),
        DoneEditing: doneEditing,
        SentEdits: ({
          cardId: sentFor,
          failed,
          leaving: toLeave,
          refused,
          sent,
        }) => {
          const current = sentFor === cardId;
          // The same card, reopened since, is not the one to leave.
          const heading = toLeave === $.model.opening ? leaving : null;
          const ended = saveEnded(edits, { current, failed, refused, sent });
          const next = $.evolve({
            // The card may have had these edits before the save was answered.
            edits: current && card ? caughtUp(card, ended) : ended,
            leaving: heading ? null : leaving,
            refused: heading ? failed : $.model.refused,
            slow: ended.saving > 0 && $.model.slow,
          });
          if (failed || !current) {
            return next;
          }
          const confirmed = next.run(HideSaved.make());
          return heading ? go(confirmed, heading) : confirmed;
        },
        SavedShown: () => $.evolve({ edits: { ...edits, confirmed: false } }),
        SaveSlow: () => $.evolve({ slow: true }),

        Escaped: dismiss,
        RequestedClose: ({ reason }) =>
          reason === "escape-key" ? dismiss() : close(),
        Pressed: ({ control }) => press(control),
        Keyed: ({ action, repeat }) => key(action, repeat),
        PickedType: () =>
          card ? $.emit(OpenCardEvent.PickType({ type: card.type })) : $.model,
        PickedTag: ({ tag }) => $.emit(OpenCardEvent.PickTag({ tag })),
        OpenedCard: ({ id: to }) => leave({ to: { card: to } }),
        OpenedBacklink: ({ id: to }) =>
          leave({ to: { card: to } }, { backlink: true }),

        PickedView: ({ view: next }) => show(next),
        ReaderBusy: ({ busy }) => $.evolve({ reader: { ...reader, busy } }),
        Jumped: ({ id: highlight }) =>
          $.evolve({
            jump: { id: highlight, seq: ($.model.jump?.seq ?? 0) + 1 },
            reader: view === "read" ? reader : NO_REQUEST,
            view: "read",
          }),
        Retried: refresh,

        ClickedEditLink: () => ask("link"),
        ClickedFolders: () => ask("folders"),
        RememberedFocus: ({ from, nested }) =>
          $.evolve({ nested, returnTo: from }),
        NestedClosed: () => $.evolve({ nested: null }),
        NestedGone: () => $.run(GiveFocusBack.make({ to: $.model.returnTo })),
        ConfirmedDelete: () => act("deleteForever", { nested: null }),
        ActionRan: ({ action, cardId: actedOn, happened }) =>
          happened &&
          LEAVES_ITS_LIST.has(action) &&
          open &&
          actedOn === card?.id
            ? $.emit(OpenCardEvent.Close())
            : $.model,
        Downloaded: () => $.evolve({ downloading: false }),
        Refreshed: ({ cardId: refreshed }) =>
          $.evolve({ refreshing: without($.model.refreshing, refreshed) }),
        SavedPdf: ({ cardId: savedFor }) =>
          $.evolve({ savingPdfs: without($.model.savingPdfs, savedFor) }),

        DroppedImage: ({ file }) => replaceImage(file, "drop"),
        PastedImage: ({ file }) => replaceImage(file, "paste"),
        PickedImage: ({ file }) => replaceImage(file, "pick"),
        ClickedResetImage: () =>
          card && hasPicture(card) && !$.model.image
            ? $.evolve({ image: { cardId: card.id, previewUrl: null } }).run(
                ResetImage.make({ cardId: card.id })
              )
            : $.model,
        ImageShown: ({ previewUrl }) =>
          $.model.image
            ? $.evolve({ image: { ...$.model.image, previewUrl } })
            : $.model,
        ImageChanged: () => $.evolve({ image: null }),
      });
    },
    subscriptions: ($) => [
      $.props.open && escapes($.props.id),
      $.props.open && hasPicture($.model.card) && pastedPictures,
      $.model.edits.saving > 0 && slowSave,
    ],
    view: (h, model) => {
      const { cardId, id, onOpenCard, open, steps } = h.props;
      const { edits, image, nested } = model;
      const { details, i18n, phone } = h.reads;
      const layout = phone ? "sheet" : "panel";
      const card = shownCard(h.props, details, model.card);
      const isLink = card?.type === "link";
      const editable = hasPicture(card);
      const highlights = (isLink && details.highlights) || NO_HIGHLIGHTS;
      const changing = image && image.cardId === card?.id ? image : null;
      const refreshing = Boolean(card && model.refreshing.includes(card.id));
      const saveState = saveStateOf(card, edits);
      const content = contentOf(card, edits);

      const controls = (shown: ClientCard): Controls => {
        const kind = cardCopyKind(shown);
        let pdf: Controls["pdf"] = null;
        if (isLink && shown.linkPdfUrl) {
          pdf = model.savingPdfs.includes(shown.id) ? "saving" : "ready";
        }
        return {
          canCopy: kind === "image" || cardCopyText(shown, content) !== "",
          canDownload: hasFile(shown),
          canFindSimilar: h.props.canFindSimilar,
          downloading: model.downloading,
          mobile: phone,
          pdf,
          refreshing,
        };
      };
      const saveStatus = () => {
        switch (saveState) {
          case "error":
          case "saved":
            return saveState;
          case "saving":
            return model.slow ? saveState : null;
          default:
            return null;
        }
      };
      const shown = card && {
        canPickType: h.props.canPickType,
        card,
        controls: controls(card),
        panel: {
          backlinks: (onOpenCard && details.backlinks) || null,
          canEditLink: Boolean(editable && card.url),
          canJump: canRead(card),
          highlights,
          image: editable
            ? {
                busy: Boolean(changing),
                canReset: Boolean(card.thumbnailOverridden),
              }
            : null,
          notes: textOf(card, edits, "notes") ?? "",
          summary: card.aiSummary ?? null,
        },
        saveStatus: model.editing === null ? saveStatus() : null,
        stage: {
          canReplaceImage: editable,
          canRetry: !card.isDeleted,
          card,
          cardLinks:
            card.type === "text"
              ? linksFrom(card.id, onOpenCard !== null, model.targets)
              : undefined,
          // Still under its window, which redraws only itself.
          content: model.editing ?? content,
          highlights: editable ? highlights : null,
          jump: model.jump,
          request: model.reader.request,
          retrying: refreshing,
          uploadingPreviewUrl: changing?.previewUrl ?? null,
          view: viewOf(card, model.view),
        },
        steps,
        title: textOf(card, edits, "metadataTitle") ?? null,
      };
      const words = i18n.t("cards.deleteForeverDialog");

      return h.div
        .class("no-box")
        .onMount(
          KeepEdits({
            cardId,
            saving: edits.saving > 0,
            updates: unsavedUpdates(card, edits),
          })
        )
        .children(
          h.span.class("not-shown").onMount(
            WatchCard({
              card: open ? card : null,
              missing: Boolean(
                detailsOf(h.props) && details.card === null && !h.props.card
              ),
            })
          ),
          CardDialog(h, {
            key: "card",
            onEmit: (event) => event,
            props: {
              class: cardModalFrameClass(layout),
              id,
              layout,
              open,
              overDeck: h.props.overDeck,
              shown,
            },
          }),
          shown &&
            canEditNote(shown.card) &&
            EditNoteWindow(h, {
              key: `note:${shown.card.id}`,
              onEmit: (event) => event,
              props: {
                cardLinks: shown.stage.cardLinks,
                content,
                open: open && model.editing !== null,
                panel: {
                  ...shown.panel,
                  canPickType: shown.canPickType,
                  card: shown.card,
                },
                saveStatus: saveStatus(),
              },
            }),
          Confirmation(h, {
            key: "delete",
            onEmit: {
              Cancel: () => Message.NestedClosed(),
              Closed: () => Message.NestedGone(),
              Confirm: () => Message.ConfirmedDelete(),
            },
            props: {
              cancelLabel: i18n.t("common")("cancel"),
              confirmLabel: words("confirm"),
              description: words("description"),
              open: nested === "delete",
              title: words("title"),
            },
          }),
          card &&
            nested === "folders" &&
            CardFolders(h, {
              key: `folders:${card.id}`,
              onEmit: () => Message.NestedClosed(),
              props: { cardId: card.id, folderIds: card.folderIds ?? [] },
            }),
          isLink &&
            card.url &&
            EditLink(h, {
              key: `link:${card.id}`,
              onEmit: {
                Close: () => Message.NestedClosed(),
                Closed: () => Message.NestedGone(),
              },
              props: {
                cardId: card.id,
                open: nested === "link",
                url: card.url,
              },
            })
        );
    },
  })
  .pipe(Component.provide(openCardCommands));
