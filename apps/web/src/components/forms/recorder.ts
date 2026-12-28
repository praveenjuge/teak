import { captureEvent } from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Clock, Effect, Fiber, Option, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { toast } from "@/components/ui/toast";
import { dataOf } from "@/lib/appStore/store";
import { currentTranslations } from "@/lib/i18n";
import { attempt, Rejected } from "@/lib/scoped";
import { fileUploads, saveIdOf } from "@/lib/upload/fileUploads";
import { accountAtom, savePrompts } from "./composerState";

/** A recording that isn't a card yet. */
interface Unsaved {
  readonly blob: Blob;
  /** Why the last try to save it failed. */
  readonly error: string | null;
  readonly extension: string;
}

export interface RecorderState {
  /** Seconds recorded. */
  readonly elapsed: number;
  /** What `runRecorder` does now; a new number replaces what it was doing. */
  readonly job: {
    readonly id: number;
    readonly kind: "record" | "save";
  } | null;
  readonly open: boolean;
  /** Set while it records. */
  readonly recorder: MediaRecorder | null;
  /** What had the focus when the dialog opened, to give it back. */
  readonly returnTo: HTMLElement | null;
  readonly saving: boolean;
  readonly unsaved: Unsaved | null;
}

const IDLE: RecorderState = {
  elapsed: 0,
  job: null,
  open: false,
  recorder: null,
  returnTo: null,
  saving: false,
  unsaved: null,
};

export const recorderAtom = Atom.make(IDLE).pipe(Atom.keepAlive);

/** What the dialog shows: it keeps its last words while it closes. */
export const recorderDialogAtom = Atom.make((get): RecorderState => {
  const now = get(recorderAtom);
  const before = get.self<RecorderState>();
  return now.open || Option.isNone(before)
    ? now
    : { ...before.value, open: false };
});

const change = (next: Partial<RecorderState>) =>
  Atom.update(recorderAtom, (now) => ({ ...now, ...next }));

let jobs = 0;
const start = (kind: "record" | "save") =>
  Effect.suspend(() => {
    jobs += 1;
    return change({ job: { id: jobs, kind } });
  });

/**
 * What has the focus now. A menu goes away with its pick, so for a menu it's
 * the button that opened it.
 */
const focusedNow = () => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || focused === document.body) {
    return null;
  }
  const opener = focused
    .closest("[role=menu]")
    ?.getAttribute("aria-labelledby");
  return opener ? document.getElementById(opener) : focused;
};

const openDialog = Atom.update(recorderAtom, (now) =>
  now.open
    ? now
    : { ...now, open: true, returnTo: now.returnTo ?? focusedNow() }
);

// Chrome and Safari expose different MediaRecorder containers: Chromium
// records WebM/Opus while Safari only records MP4/AAC. Pick the first
// supported type so recordings save as audio cards on every browser.
const FORMATS = [
  { extension: "webm", mimeType: "audio/webm;codecs=opus" },
  { extension: "m4a", mimeType: "audio/mp4" },
] as const;

const supportedFormat = () =>
  (typeof MediaRecorder === "undefined"
    ? undefined
    : FORMATS.find(({ mimeType }) =>
        MediaRecorder.isTypeSupported(mimeType)
      )) ?? FORMATS[0];

/** The microphone, let go when the Scope closes, even if granted after. */
const microphone = Effect.gen(function* () {
  const asked = yield* Effect.forkDetach(
    attempt(() => navigator.mediaDevices.getUserMedia({ audio: true }))
  );
  yield* Effect.addFinalizer(() =>
    Fiber.join(asked).pipe(
      Effect.tap((stream) =>
        Effect.sync(() => {
          for (const track of stream.getTracks()) {
            track.stop();
          }
        })
      ),
      Effect.ignore,
      Effect.forkDetach
    )
  );
  return yield* Fiber.join(asked);
});

/** Records until the recorder stops; interrupting throws the sound away. */
const soundFrom = (recorder: MediaRecorder, mimeType: string) =>
  Effect.callback<Blob>((resume) => {
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };
    recorder.onstop = () =>
      resume(
        Effect.sync(
          () => new Blob(chunks, { type: recorder.mimeType || mimeType })
        )
      );
    return Effect.sync(() => {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
    });
  });

const countSeconds = Effect.sleep(1000).pipe(
  Effect.andThen(
    Atom.update(recorderAtom, (now) => ({ ...now, elapsed: now.elapsed + 1 }))
  ),
  Effect.forever
);

const trying = <A>(run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new Rejected({ cause }) });

const recordSound = Effect.gen(function* () {
  const stream = yield* microphone;
  const { extension, mimeType } = supportedFormat();
  const recorder = yield* trying(() => new MediaRecorder(stream, { mimeType }));
  const sound = yield* Effect.forkScoped(soundFrom(recorder, mimeType), {
    startImmediately: true,
  });
  yield* trying(() => recorder.start());
  yield* change({ elapsed: 0, recorder });
  yield* Effect.forkScoped(countSeconds);
  return { blob: yield* Fiber.join(sound), extension };
}).pipe(Effect.scoped);

/** Saves the recording as a card, or keeps the dialog up to try again. */
const save = Effect.gen(function* () {
  const { unsaved } = yield* Atom.get(recorderAtom);
  if (!unsaved) {
    return;
  }
  const { showCreateFailure, t: words } = yield* savePrompts;
  const t = words("forms.addCardActions");
  const { blob, extension } = unsaved;
  const toastId = toast.loading(t("savingRecording"));
  const keep = (error: string) =>
    Effect.andThen(
      change({ saving: false, unsaved: { blob, error, extension } }),
      openDialog
    );
  yield* change({ saving: true, unsaved: { blob, error: null, extension } });
  captureEvent("card_create_submitted", {
    card_type: "audio",
    source: "web",
    via: "recording",
  });
  const { uploadFile } = yield* fileUploads;
  const now = yield* Clock.currentTimeMillis;
  yield* uploadFile(
    new File([blob], `recording_${now}.${extension}`, {
      type: blob.type,
    }),
    { content: "", recordingTimestamp: now, saveId: saveIdOf(blob) }
  ).pipe(
    Effect.flatMap((result) => {
      if (result.success) {
        toast.success(t("recordingSaved"), { id: toastId });
        return change({
          elapsed: 0,
          open: false,
          saving: false,
          unsaved: null,
        });
      }
      const limit = showCreateFailure(result, { id: toastId });
      if (limit) {
        return keep(
          words("forms.limits")(
            limit === "cardLimit" ? "cardLimitReached" : "rateLimited"
          )
        );
      }
      toast.dismiss(toastId);
      return keep(t("recordingNotSaved"));
    }),
    Effect.catchDefect((error) => {
      toast.dismiss(toastId);
      captureClientException(error, { "ui.action": "save-recording" });
      return keep(t("recordingNotSaved"));
    }),
    Effect.onInterrupt(() => Effect.sync(() => toast.dismiss(toastId)))
  );
});

const startFailure = (error: unknown) => {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "microphoneDenied";
  }
  return error instanceof DOMException && error.name === "NotFoundError"
    ? "microphoneMissing"
    : "recordingStartFailed";
};

const record = (loadDialog: Effect.Effect<unknown, Rejected>) =>
  // Don't ask for the microphone until the user can stop the recording.
  loadDialog.pipe(
    Effect.andThen(openDialog),
    Effect.andThen(recordSound),
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.gen(function* () {
          const { t } = (yield* currentTranslations)();
          yield* change({ open: false, recorder: null });
          toast.error(t("forms.addCardActions")(startFailure(error.cause)));
        }),
      onSuccess: ({ blob, extension }) =>
        change({
          recorder: null,
          saving: true,
          unsaved: { blob, error: null, extension },
        }).pipe(Effect.andThen(save)),
    })
  );

/**
 * Opens the dialog and records. A recording still waiting to be saved
 * reopens its dialog instead of starting another: closing the dialog mustn't
 * hide it for good.
 */
export const recordAudio = Effect.gen(function* () {
  if ((yield* Atom.get(recorderAtom)).unsaved) {
    yield* openDialog;
    return;
  }
  if (dataOf(yield* Atom.get(accountAtom))?.canCreateCard === false) {
    (yield* savePrompts).showUpgradeToast();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    const { t } = (yield* currentTranslations)();
    toast.error(t("forms.addCardActions")("microphoneUnsupported"));
    return;
  }
  // Now, before the dialog's code loads: a menu closes in the meantime.
  yield* change({ returnTo: focusedNow() });
  yield* start("record");
});

export const stopRecording = Effect.gen(function* () {
  const { recorder } = yield* Atom.get(recorderAtom);
  if (recorder) {
    yield* change({ recorder: null, saving: true });
    recorder.stop();
  }
});

export const discardRecording = Atom.update(recorderAtom, ({ returnTo }) => ({
  ...IDLE,
  returnTo,
}));

/** Closes the dialog: a recording on its way to the library carries on. */
export const dismissRecorder = Effect.flatMap(
  Atom.get(recorderAtom),
  ({ saving }) => (saving ? change({ open: false }) : discardRecording)
);

export const retrySaving = Effect.flatMap(
  Atom.get(recorderAtom),
  ({ saving, unsaved }) => (unsaved && !saving ? start("save") : Effect.void)
);

export const downloadRecording = Effect.gen(function* () {
  const { unsaved } = yield* Atom.get(recorderAtom);
  if (!unsaved) {
    return;
  }
  const now = yield* Clock.currentTimeMillis;
  const url = URL.createObjectURL(unsaved.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `recording_${now}.${unsaved.extension}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  yield* Effect.sleep(0);
  URL.revokeObjectURL(url);
});

/**
 * Gives the focus back once the dialog is gone. A card's own dialog can take
 * it while this one leaves the browser's top layer.
 */
export const giveFocusBack = Effect.gen(function* () {
  const { open, returnTo } = yield* Atom.get(recorderAtom);
  if (open) {
    return;
  }
  yield* change({ returnTo: null });
  const focused = document.activeElement;
  if (
    returnTo?.isConnected &&
    (focused === document.body ||
      // The browser takes a moment to let go of a button in the closed dialog.
      focused?.closest("[inert]") ||
      returnTo.closest("[role=dialog]")?.contains(focused))
  ) {
    returnTo.focus({ preventScroll: true });
  }
});

/** Records and saves, for as long as the signed-in app is open. */
export const runRecorder = (loadDialog: Effect.Effect<unknown, Rejected>) =>
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => Atom.set(recorderAtom, IDLE));
    yield* Atom.toStream(recorderAtom).pipe(
      Stream.map(({ job }) => job),
      Stream.changesWith((before, now) => before?.id === now?.id),
      Stream.switchMap((job) =>
        job
          ? Stream.fromEffectDrain(
              job.kind === "record" ? record(loadDialog) : save
            )
          : Stream.empty
      ),
      Stream.runDrain,
      Effect.forkScoped
    );
  });
