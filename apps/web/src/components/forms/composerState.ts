import { captureEvent } from "@teak/shared/analytics";
import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom } from "@/lib/appStore/ui";
import { readComposerDraft, storeComposerDraft } from "@/lib/composerDraft";
import { currentTranslations } from "@/lib/i18n";
import { focusNewNoteComposer } from "@/lib/keyboardShortcuts";
import { accountQueries } from "@/lib/queries/account";
import { cardQueries } from "@/lib/queries/cards";
import { routerAtom } from "@/lib/routerAtom";
import { listen } from "@/lib/scoped";
import { upgradePrompts } from "@/lib/upgradePrompts";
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
  /** Someone asked to write before a composer was on the page. */
  readonly focusPending: boolean;
  /** Whose draft this is, once the account is known. */
  readonly owner: string | null;
  readonly pasteJobs: readonly PasteJob[];
  readonly pasteReachedLimit: boolean;
  /** Saves on their way, which closing the tab would stop. */
  readonly saving: number;
  /** A composer has been on the page, so what was typed as it loaded is here. */
  readonly shown: boolean;
}

const EMPTY: ComposerState = {
  content: "",
  draftStored: true,
  focusPending: false,
  owner: null,
  pasteJobs: [],
  pasteReachedLimit: false,
  saving: 0,
  shown: false,
};

/**
 * The composer's state, shared by every composer the library draws (in the
 * grid, or alone in an empty library), so a draft outlives any of them.
 */
export const composerAtom = Atom.make(EMPTY).pipe(Atom.keepAlive);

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

/** Starts writing now, or as soon as a composer is on the page. */
export const requestFocus = Effect.suspend(() =>
  focusNewNoteComposer() ? Effect.void : change(() => ({ focusPending: true }))
);

export const focusHandled = change(() => ({ focusPending: false }));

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
  const prompts = upgradePrompts(t("forms.limits"), (path) => {
    registry.get(routerAtom)?.navigate({ href: path });
  });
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

const wouldLose = Atom.map(
  composerAtom,
  ({ content, draftStored, saving }) =>
    saving > 0 || (content.trim() !== "" && !draftStored)
);

/** Asks before the tab closes on a note that would be lost with it. */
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
  yield* Effect.addFinalizer(() => Atom.set(composerAtom, EMPTY));
  yield* Effect.forEach(
    [followAccount, followPastes, warnBeforeLeaving],
    (follow) => Effect.forkScoped(follow),
    { discard: true }
  );
});
