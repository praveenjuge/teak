import { captureEvent } from "@teak/shared/telemetry/analytics";
import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  LINK_PASTE_ACTIVE_CODE,
  LINK_PASTE_LIMIT,
  LINK_PASTE_MAX_INPUT,
} from "@teak/shared/constants";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { toast } from "@/components/ui/toast";
import {
  MANUAL_CLOSE_TOAST_OPTIONS,
  UNDO_TOAST_DURATION_MS,
} from "@/constants/toast";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { type AppServices, StoreService, writer } from "@/lib/appStore/ui";
import { createNote, type NoteToSave } from "@/lib/cardMutations";
import { makeCardRunner } from "@/lib/cardRunner";
import { currentTranslations } from "@/lib/i18n";
import { markdownTools } from "@/lib/markdownLater";
import { fullOffline } from "@/lib/offlineSync";
import { runAppCommand } from "@/lib/runAppCommand";
import { fire } from "@/lib/scoped";
import { serverErrorMessage } from "@/lib/serverErrors";
import { isRefusedWith, V1Refusal } from "@/lib/v1Errors";
import {
  accountAtom,
  addPasteJob,
  draftAtom,
  openNewNoteWith,
  restoreDraft,
  savePrompts,
  setDraft,
  whileSaving,
} from "./composerState";

export type OpenCard = (cardId: string) => void;

export interface SaveNoteOptions {
  /** Offers to take the new card back, for a save made without asking. */
  readonly offersUndo?: boolean;
  readonly onNotSaved?: Effect.Effect<void, never, AppServices>;
  /** Opens a card the note was already in, from its notification. */
  readonly onOpenCard?: OpenCard;
  readonly onRestored?: Effect.Effect<void, never, AppServices>;
  readonly via?: "text_form" | "empty_search" | "link_paste";
}

/**
 * `createNote`, refused as the server would when the plan is full and the
 * browser offline: a synced refusal reaches no one, and the note is gone.
 */
const noteWriter = Effect.gen(function* () {
  const create = yield* writer(createNote);
  const account = dataOf(yield* Atom.get(accountAtom));
  return (note: NoteToSave) =>
    Effect.flatMap(fullOffline(account), (full) =>
      full
        ? Effect.fail(
            new V1Refusal({
              code: CARD_ERROR_CODES.CARD_LIMIT_REACHED,
              details: {},
              message: CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED,
              operationId: "createCard",
              status: 400,
            })
          )
        : create(note)
    );
});

const openAction = (label: string, cardId: string, open?: OpenCard) =>
  open ? { action: { label, onClick: () => open(cardId) } } : {};

const sayFailed = (error: unknown, toastId: string, fallback: string) =>
  Effect.map(savePrompts, ({ showCreateFailure, t }) => {
    if (!showCreateFailure(error, { id: toastId })) {
      // A plain Error here is the transport's own text ("The request failed
      // (500)"), which isn't for people; server reasons still come through.
      toast.error(serverErrorMessage(t("errors"), error, fallback), {
        id: toastId,
      });
    }
  });

const restoreFromTrash = (
  text: string,
  toastId: string,
  { onOpenCard, onRestored = Effect.void }: SaveNoteOptions
) =>
  Effect.gen(function* () {
    const { t: words } = yield* savePrompts;
    const t = words("forms.addCard");
    toast.loading(t("restoring"), { id: toastId });
    const { noteCaptureSavedMessage, prepareNoteCapture } =
      yield* markdownTools;
    const capture = prepareNoteCapture(text);
    const create = yield* noteWriter;
    yield* Effect.matchEffect(
      create({ ...capture, trashedDuplicate: "restore" }),
      {
        onFailure: (error) => {
          console.error("Failed to restore card:", error);
          return sayFailed(error, toastId, t("restoreFailed"));
        },
        onSuccess: (saved) => {
          let message = noteCaptureSavedMessage(capture, words("textEditor"));
          if (saved.wasTrashed) {
            message = t("restoredFromTrash");
          } else if (saved.outcome === "resaved") {
            message = t("resaved");
          }
          toast.success(message, {
            id: toastId,
            ...openAction(t("open"), saved.cardId, onOpenCard),
          });
          return onRestored;
        },
      }
    );
  });

/** Saves a note and says how it went; false when it wasn't saved. */
export const saveNote = (
  text: string,
  options: SaveNoteOptions = {}
): Effect.Effect<boolean, never, AppServices> =>
  Effect.gen(function* () {
    const {
      offersUndo = false,
      onNotSaved = Effect.void,
      onOpenCard,
      via = "text_form",
    } = options;
    const { t: words } = yield* savePrompts;
    const services = yield* Effect.context<AppServices>();
    const t = words("forms.addCard");
    const toastId = toast.loading(
      navigator.onLine ? words("common")("saving") : t("savingOffline")
    );
    captureEvent("card_create_submitted", {
      card_type: via === "link_paste" ? "link" : "text",
      source: "web",
      via,
    });
    const { noteCaptureSavedMessage, prepareNoteCapture } =
      yield* markdownTools;
    const capture = prepareNoteCapture(text);
    const create = yield* noteWriter;
    const { moveToTrash: trash } = makeCardRunner(
      yield* StoreService,
      yield* currentTranslations
    );
    return yield* Effect.matchEffect(
      create({ ...capture, trashedDuplicate: "report" }),
      {
        onFailure: (error) => {
          console.error("Failed to create card:", error);
          return onNotSaved.pipe(
            Effect.andThen(sayFailed(error, toastId, t("saveFailed"))),
            Effect.as(false)
          );
        },
        onSuccess: (saved) => {
          if (saved.outcome === "inTrash") {
            // Nothing was saved: the toast offers the card in Trash instead
            // of a second copy.
            toast.info(t("inTrash"), {
              ...MANUAL_CLOSE_TOAST_OPTIONS,
              action: {
                label: t("restore"),
                onClick: () =>
                  fire(
                    Effect.provideContext(
                      restoreFromTrash(text, toastId, options),
                      services
                    )
                  ),
              },
              id: toastId,
            });
            return Effect.as(onNotSaved, false);
          }
          if (saved.outcome === "resaved") {
            toast.success(
              saved.wasArchived ? t("resavedFromArchive") : t("resaved"),
              {
                id: toastId,
                ...openAction(t("open"), saved.cardId, onOpenCard),
              }
            );
          } else {
            toast.success(
              noteCaptureSavedMessage(capture, words("textEditor")),
              {
                id: toastId,
                ...(offersUndo && {
                  action: {
                    label: words("common")("undo"),
                    onClick: () =>
                      fire(
                        Effect.provideContext(trash([saved.cardId]), services)
                      ),
                  },
                  duration: UNDO_TOAST_DURATION_MS,
                }),
              }
            );
          }
          return Effect.succeed(true);
        },
      }
    );
  });

/** A search saved as a note is on its way. */
export const savingSearchAtom = Atom.make(false).pipe(Atom.keepAlive);

/**
 * "Save as a note" for a search that found nothing. One save at a time, since
 * offline or on a slow connection the empty state stays until the server
 * answers and each click would save another copy.
 */
export const saveSearchAsNote = (text: string, onOpenCard?: OpenCard) =>
  Effect.gen(function* () {
    if (yield* Atom.get(savingSearchAtom)) {
      return;
    }
    yield* Atom.set(savingSearchAtom, true);
    yield* Effect.ensuring(
      saveNote(text, { onOpenCard, via: "empty_search" }),
      Atom.set(savingSearchAtom, false)
    );
  });

const saveLinks = (submitted: string, links: readonly string[]) =>
  Effect.gen(function* () {
    const { t: words } = yield* savePrompts;
    const t = words("forms.pasteLinks");
    const urls = links.slice(0, LINK_PASTE_MAX_INPUT);
    const toastId = toast.loading(
      t("progress", {
        done: 0,
        total: Math.min(links.length, LINK_PASTE_LIMIT),
      })
    );
    captureEvent("card_create_submitted", {
      card_type: "link",
      source: "web",
      via: "link_paste",
    });
    const start = yield* writer(v1Mutation("startLinkPaste"));
    yield* Effect.matchEffect(start({ body: { urls } }), {
      onFailure: (error) => {
        console.error("Failed to start saving links:", error);
        toast.error(
          isRefusedWith(error, LINK_PASTE_ACTIVE_CODE)
            ? t("active")
            : t("failed"),
          { id: toastId }
        );
        return restoreDraft(submitted);
      },
      onSuccess: ({ id }) =>
        addPasteJob({
          extraOmitted: links.length - urls.length,
          jobId: id,
          toastId,
        }),
    });
  });

/**
 * Saves the draft. It is read once the Markdown tools are here, and cleared
 * in the same turn, so saving again while they load finds nothing left.
 */
export const submitDraft = Effect.gen(function* () {
  const tools = yield* markdownTools;
  const submitted = yield* Atom.get(draftAtom);
  if (!submitted.trim()) {
    yield* setDraft("");
    return;
  }
  const links = tools.extractLinkList(submitted);
  const account = dataOf(yield* Atom.get(accountAtom));
  if (!links && account?.canCreateCard === false) {
    const { showUpgradeToast } = yield* savePrompts;
    showUpgradeToast();
    return;
  }
  yield* setDraft("");
  yield* whileSaving(saveText(submitted, links));
});

/** Saves a note or a list of links, which becomes the draft if it can't. */
const saveText = (
  text: string,
  links: readonly string[] | null,
  options: SaveNoteOptions = {}
) =>
  Effect.gen(function* () {
    if (links) {
      return yield* saveLinks(text, links);
    }
    const services = yield* Effect.context<AppServices>();
    yield* saveNote(text, {
      ...options,
      onNotSaved: restoreDraft(text),
      onOpenCard: (cardId) =>
        fire(
          Effect.provideContext(
            runAppCommand({ cardId, kind: "card" }),
            services
          )
        ),
      onRestored: Effect.flatMap(Atom.get(draftAtom), (now) =>
        now.trim() === text.trim() ? setDraft("") : Effect.void
      ),
    });
  });

const LINK = /^https?:\/\/\S+$/i;

/**
 * Text pasted on the library, where nothing is being written: a link saves at
 * once, a list of links too, and anything else opens in a new note.
 */
export const savePasted = (pasted: string) =>
  Effect.gen(function* () {
    const text = pasted.trim();
    if (!text) {
      return;
    }
    const { extractLinkList } = yield* markdownTools;
    const links = extractLinkList(text);
    if (!(links || (LINK.test(text) && isSafeExternalUrl(text)))) {
      return yield* openNewNoteWith(text);
    }
    const account = dataOf(yield* Atom.get(accountAtom));
    if (!links && account?.canCreateCard === false) {
      (yield* savePrompts).showUpgradeToast();
      return;
    }
    yield* whileSaving(
      saveText(text, links, { offersUndo: true, via: "link_paste" })
    );
  });
