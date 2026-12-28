import { captureEvent } from "@teak/shared/telemetry/analytics";
import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { refusedEditsAtom } from "@/components/card-modal/refusedEdits";
import { toast } from "@/components/ui/toast";
import {
  MANUAL_CLOSE_TOAST_OPTIONS,
  UNDO_TOAST_DURATION_MS,
} from "@/constants/toast";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom } from "@/lib/appStore/ui";
import { readComposerDraft, storeComposerDraft } from "@/lib/composerDraft";
import { currentTranslations } from "@/lib/i18n";
import { accountQueries } from "@/lib/queries/account";
import { cardQueries } from "@/lib/queries/cards";
import { openerIn } from "@/lib/routerAtom";
import { fire, listen } from "@/lib/scoped";
import { upgradePrompts } from "@/lib/upgradePrompts";
import { catchEarlyKeys } from "./earlyKeys";
import { linkPasteToast } from "./linkPasteToast";

/** A pasted list of links the server is saving, and the toast that says so. */
export interface PasteJob {
  readonly extraOmitted: number;
  readonly jobId: string;
  readonly toastId: string;
}

export interface ComposerState {
  readonly content: string;
  /** False once the browser refused to keep the draft. */
  readonly draftStored: boolean;
  /** The window a new note is written in is open. */
  readonly open: boolean;
  /** Whose draft this is, once the account is known. */
  readonly owner: string | null;
  readonly pasteJobs: readonly PasteJob[];
  readonly pasteReachedLimit: boolean;
  /** Saves on their way, which closing the tab would stop. */
  readonly saving: number;
  /** The first card or the window has been on the page, so what was typed as it loaded is here. */
  readonly shown: boolean;
}

export const EMPTY_COMPOSER: ComposerState = {
  content: "",
  draftStored: true,
  open: false,
  owner: null,
  pasteJobs: [],
  pasteReachedLimit: false,
  saving: 0,
  shown: false,
};

/**
 * The new note's state, shared by the library's first card and the window the
 * note is written in, so a draft outlives either of them.
 */
export const composerAtom = Atom.make(EMPTY_COMPOSER).pipe(Atom.keepAlive);

const change = (update: (now: ComposerState) => Partial<ComposerState>) =>
  Atom.update(composerAtom, (now) => ({ ...now, ...update(now) }));

/** The draft; writing it also keeps it in this browser for its owner. */
export const draftAtom = Atom.writable(
  (get) => get(composerAtom).content,
  (context, content: string) => {
    const now = context.get(composerAtom);
    context.set(composerAtom, {
      ...now,
      content,
      draftStored: now.owner
        ? storeComposerDraft(now.owner, content)
        : now.draftStored,
    });
  }
);

export const setDraft = (content: string) => Atom.set(draftAtom, content);

const appendText = (draft: string, text: string) => {
  if (!draft.trim()) {
    return text;
  }
  return text.trim() ? `${draft}\n\n${text}` : draft;
};

/** Puts back a note that didn't save, before whatever was written since. */
export const restoreDraft = (submitted: string) =>
  Effect.flatMap(Atom.get(draftAtom), (newer) =>
    setDraft(appendText(submitted, newer))
  );

/** Text shared to the app, or in a link to it, joins the draft once. */
export const addSharedText = (text: string) =>
  Effect.flatMap(Atom.get(draftAtom), (current) =>
    text.trim() && !current.includes(text)
      ? setDraft(appendText(current, text))
      : Effect.void
  );

export const addPasteJob = (job: PasteJob) =>
  change(({ pasteJobs }) => ({
    pasteJobs: [...pasteJobs.filter(({ jobId }) => jobId !== job.jobId), job],
  }));

export const whileSaving = <A, E, R>(save: Effect.Effect<A, E, R>) =>
  change(({ saving }) => ({ saving: saving + 1 })).pipe(
    Effect.andThen(save),
    Effect.ensuring(change(({ saving }) => ({ saving: saving - 1 })))
  );

/** The app's words and its way to Pro, for what a save says. */
export const savePrompts = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry;
  const { t } = (yield* currentTranslations)();
  const prompts = upgradePrompts(t("forms.limits"), openerIn(registry));
  return { t, ...prompts };
});

/** The signed-in account, read for as long as the composer's state is kept. */
export const accountAtom = queryAtom(accountQueries.me());

/**
 * Brings back the draft its owner left in this browser, once a composer shows
 * it: the server draws the box empty, and what someone types into it before
 * the page is live joins the draft instead of taking its place.
 */
const claimDraft = Effect.gen(function* () {
  const { content, owner, shown } = yield* Atom.get(composerAtom);
  const accountId = dataOf(yield* Atom.get(accountAtom))?.id;
  if (!(shown && accountId) || owner === accountId) {
    return;
  }
  yield* change(() => ({ owner: accountId }));
  const stored = readComposerDraft(accountId);
  yield* setDraft(
    stored.trim() && !content.includes(stored)
      ? appendText(stored, content)
      : content
  );
});

export const composerShown = Effect.andThen(
  change(() => ({ shown: true })),
  claimDraft
);

/** Opens the window a new note is written in, over whatever page shows. */
export const openNewNote = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry;
  yield* change(() => ({ open: true, shown: true }));
  yield* Effect.forkDetach(
    catchEarlyKeys(
      () => registry.get(composerAtom).open,
      (edit) => registry.set(draftAtom, edit(registry.get(draftAtom)))
    ),
    { startImmediately: true }
  );
  yield* claimDraft;
});

export const closeNewNote = change(() => ({ open: false }));

/** Text pasted on the library, in a new note. */
export const openNewNoteWith = (text: string) =>
  Effect.andThen(
    openNewNote,
    Effect.flatMap(Atom.get(draftAtom), (draft) =>
      setDraft(appendText(draft, text))
    )
  );

/** Closes the window without saving, and offers the note back for a moment. */
export const discardDraft = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry;
  const discarded = yield* Atom.get(draftAtom);
  const { t } = (yield* currentTranslations)();
  yield* closeNewNote;
  yield* setDraft("");
  if (!discarded.trim()) {
    return;
  }
  toast.info(t("forms.addCard")("discarded"), {
    action: {
      label: t("common")("undo"),
      onClick: () =>
        fire(
          Effect.andThen(restoreDraft(discarded), openNewNote).pipe(
            Effect.provideService(AtomRegistry.AtomRegistry, registry)
          )
        ),
    },
    duration: UNDO_TOAST_DURATION_MS,
  });
});

const followAccount = Atom.toStream(accountAtom).pipe(
  Stream.runForEach((result) => {
    const account = dataOf(result);
    if (!account) {
      return Effect.void;
    }
    return Effect.andThen(
      claimDraft,
      // An upgrade makes room for the links a paste had to leave out.
      account.canCreateCard
        ? change(() => ({ pasteReachedLimit: false }))
        : Effect.void
    );
  })
);

/** Says how one paste is going, until it ends. */
const followPaste = (job: PasteJob) =>
  Atom.toStream(queryAtom(cardQueries.linkPaste({ pasteId: job.jobId }))).pipe(
    Stream.map(dataOf),
    Stream.filter((progress) => progress !== undefined),
    Stream.mapEffect((progress) =>
      Effect.gen(function* () {
        const id = job.toastId;
        if (progress === null) {
          toast.dismiss(id);
          return "ended";
        }
        const { handleUpgrade, t } = yield* savePrompts;
        const { kind, message } = linkPasteToast(
          progress,
          job.extraOmitted,
          t("forms.pasteLinks")
        );
        if (kind === "loading") {
          toast.loading(message, { id });
        } else if (kind === "limit") {
          captureEvent("upgrade_prompt_shown", { placement: "paste_toast" });
          toast.error(message, {
            ...MANUAL_CLOSE_TOAST_OPTIONS,
            action: {
              label: t("forms.limits")("upgrade"),
              onClick: () => handleUpgrade("paste_toast"),
            },
            id,
          });
        } else {
          toast[kind](message, { id });
        }
        return kind;
      })
    ),
    Stream.takeUntil((kind) => kind !== "loading"),
    Stream.runForEach((kind) =>
      kind === "loading"
        ? Effect.void
        : change(({ pasteJobs, pasteReachedLimit }) => ({
            pasteJobs: pasteJobs.filter(({ jobId }) => jobId !== job.jobId),
            pasteReachedLimit: pasteReachedLimit || kind === "limit",
          }))
    )
  );

const followPastes = Effect.gen(function* () {
  const followed = new Set<string>();
  yield* Atom.toStream(composerAtom).pipe(
    Stream.runForEach(({ pasteJobs }) =>
      Effect.forEach(
        pasteJobs.filter(({ jobId }) => !followed.has(jobId)),
        (job) => {
          followed.add(job.jobId);
          return Effect.forkScoped(followPaste(job));
        },
        { discard: true }
      )
    )
  );
});

const wouldLose = Atom.make((get) => {
  const { content, draftStored, saving } = get(composerAtom);
  return (
    saving > 0 ||
    (content.trim() !== "" && !draftStored) ||
    get(refusedEditsAtom).size > 0
  );
});

/** Asks before the tab closes on text that would be lost with it. */
const warnBeforeLeaving = Atom.toStream(wouldLose).pipe(
  Stream.changes,
  Stream.switchMap((active) =>
    active
      ? Stream.callback<never>(() =>
          listen(window, "beforeunload", (event: BeforeUnloadEvent) => {
            event.preventDefault();
            // Older Chrome and Safari need returnValue set to show the prompt.
            event.returnValue = "";
          })
        )
      : Stream.empty
  ),
  Stream.runDrain
);

/** Keeps the composer's state for as long as the signed-in app is open. */
export const runComposer = Effect.gen(function* () {
  yield* Effect.addFinalizer(() =>
    Effect.andThen(
      Atom.set(composerAtom, EMPTY_COMPOSER),
      Atom.set(refusedEditsAtom, new Map())
    )
  );
  yield* Effect.forEach(
    [followAccount, followPastes, warnBeforeLeaving],
    (follow) => Effect.forkScoped(follow),
    { discard: true }
  );
});
