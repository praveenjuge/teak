import {
  CARD_ERROR_CODES,
  MAX_FILES_PER_UPLOAD,
  type UploadMultipleFilesResultItem,
} from "@teak/shared";
import { captureEvent } from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { inferFileFormat } from "@teak/shared/files/fileFormats";
import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ToastOptions, toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS, TOAST_IDS } from "@/constants/toast";
import type { AppServices } from "@/lib/appStore/ui";
import { currentTranslations, type Translations } from "@/lib/i18n";
import { openerIn } from "@/lib/routerAtom";
import { translateServerMessage } from "@/lib/serverErrors";
import { upgradePrompts } from "@/lib/upgradePrompts";
import {
  capBatchForQueue,
  describeUploadFailures,
  formatPartialFailureMessage,
  formatSkippedNote,
  summarizeBatchResults,
} from "./fileDrop";
import { fileUploads } from "./fileUploads";
import {
  pendingUploadOf,
  uploadFails,
  uploadLands,
  uploadMoves,
  uploadStarts,
} from "./pendingUploads";

/**
 * Files on their way into the library, wherever they came from: dropped,
 * pasted, picked or shared. They wait here, and one fiber (`runUploads`)
 * takes everything waiting as a batch, uploads it, and takes again until
 * nothing waits, then says once how it went.
 */
interface Uploads {
  readonly isUploading: boolean;
  /** Files in the batch going up now. */
  readonly sending: number;
  /** Files over the cap since this run began. */
  readonly skipped: number;
  readonly waiting: readonly File[];
}

const NONE: Uploads = {
  isUploading: false,
  sending: 0,
  skipped: 0,
  waiting: [],
};

export const uploadsAtom = Atom.make(NONE).pipe(Atom.keepAlive);

const id = TOAST_IDS.uploadQueue;
const LOADING: ToastOptions = {
  closeButton: false,
  dismissible: false,
  duration: Number.POSITIVE_INFINITY,
  id,
};
const SUCCESS: ToastOptions = {
  closeButton: false,
  dismissible: true,
  duration: 4000,
  id,
};
const NOTICE: ToastOptions = {
  closeButton: true,
  dismissible: true,
  duration: 6000,
  id,
};
const FAILURE: ToastOptions = { ...MANUAL_CLOSE_TOAST_OPTIONS, id };

/** Each file shows as a card at once, and uploads in its turn. */
export const enqueueFiles = Effect.fnUntraced(function* (
  files: readonly File[]
) {
  if (files.length === 0) {
    return;
  }
  const now = yield* Atom.get(uploadsAtom);
  const { accepted, rejectedCount } = capBatchForQueue(
    [...files],
    now.sending + now.waiting.length,
    MAX_FILES_PER_UPLOAD
  );
  yield* Effect.forEach(accepted, uploadStarts, { discard: true });
  yield* Atom.set(uploadsAtom, {
    ...now,
    isUploading: true,
    skipped: now.skipped + rejectedCount,
    waiting: [...now.waiting, ...accepted],
  });
});

/** Sends a failed file up again. */
export const retryUpload = (id: string) =>
  Effect.flatMap(Atom.get(pendingUploadOf(id)), (entry) =>
    entry ? enqueueFiles([entry.file]) : Effect.void
  );

const takeWaiting = Atom.modify(uploadsAtom, (now) => [
  now.waiting,
  { ...now, sending: now.waiting.length, waiting: [] },
]);

const reportSubmitted = (files: readonly File[]) => {
  for (const file of files) {
    captureEvent("card_create_submitted", {
      card_type:
        inferFileFormat({ fileName: file.name, mimeType: file.type })
          ?.cardType ?? "document",
      source: "web",
      via: "file_upload",
    });
  }
};

const sayHowItWent = (
  results: UploadMultipleFilesResultItem[],
  skipped: number,
  { intl, t: words }: Translations,
  goTo: (path: string) => void
) => {
  const t = words("providers.fileDrop");
  const tUpload = words("lib.upload");
  const summary = summarizeBatchResults(results);
  const skippedNote = formatSkippedNote(skipped, MAX_FILES_PER_UPLOAD, tUpload);
  const withSkippedNote = (message: string) =>
    skippedNote ? `${message} ${skippedNote}` : message;

  if (summary.failures.length === 0) {
    if (skippedNote) {
      toast.warning(
        withSkippedNote(t("uploadedSentence", { count: summary.total })),
        NOTICE
      );
    } else {
      toast.success(t("uploaded", { count: summary.total }), SUCCESS);
    }
    return;
  }

  const failedWith = (code: string) =>
    summary.failures.find(
      (failure) => !failure.success && failure.errorCode === code
    );
  const limited =
    failedWith(CARD_ERROR_CODES.CARD_LIMIT_REACHED) ??
    failedWith(CARD_ERROR_CODES.RATE_LIMITED);
  if (limited) {
    upgradePrompts(words("forms.limits"), goTo).showCreateFailure(limited, {
      ...FAILURE,
      id,
      note: skippedNote || undefined,
    });
    return;
  }

  const failures = summary.failures.map((failure) =>
    failure.success
      ? failure
      : {
          ...failure,
          error: translateServerMessage(words("errors"), failure.error),
        }
  );
  let message = formatPartialFailureMessage(
    { ...summary, failures },
    tUpload,
    intl
  );
  if (summary.successCount === 0) {
    const reason =
      describeUploadFailures(failures, tUpload, intl) || t("uploadFailed");
    message =
      summary.total === 1
        ? reason
        : t("uploadFailedMany", { count: summary.total, reason });
  }
  toast.error(withSkippedNote(message), FAILURE);
};

/** Uploads everything waiting, and whatever joins it meanwhile. */
const uploadWaiting: Effect.Effect<void, never, AppServices> = Effect.gen(
  function* () {
    const registry = yield* AtomRegistry.AtomRegistry;
    const words = (yield* currentTranslations)();
    const t = words.t("providers.fileDrop");
    const here = Effect.provideService(AtomRegistry.AtomRegistry, registry);
    const { uploadFiles } = yield* fileUploads;
    toast.loading(t("uploading"), LOADING);

    const results: UploadMultipleFilesResultItem[] = [];
    let batch = yield* takeWaiting;
    while (batch.length > 0) {
      reportSubmitted(batch);
      results.push(
        ...(yield* uploadFiles(batch, {
          ended: (file, result) =>
            here(
              result.success
                ? uploadLands(file, result.cardId)
                : uploadFails(
                    file,
                    result.error
                      ? translateServerMessage(words.t("errors"), result.error)
                      : t("uploadFailed")
                  )
            ),
          progress: (file, progress) =>
            here(uploadMoves(file, Math.round(progress))),
        }))
      );
      batch = yield* takeWaiting;
    }

    const { skipped } = yield* Atom.get(uploadsAtom);
    sayHowItWent(results, skipped, words, openerIn(registry));
  }
).pipe(
  Effect.catchDefect((error) =>
    Effect.gen(function* () {
      captureClientException(error, { "ui.action": "upload-files" });
      const { t } = (yield* currentTranslations)();
      toast.error(t("providers.fileDrop")("uploadFailed"), FAILURE);
    })
  ),
  Effect.onInterrupt(() => Effect.sync(() => toast.dismiss(id))),
  Effect.ensuring(
    Atom.update(uploadsAtom, ({ waiting }) => ({
      ...NONE,
      isUploading: waiting.length > 0,
      waiting,
    }))
  ),
  Effect.withSpan("upload.queue")
);

/** Uploads what `enqueueFiles` queues, for as long as the app is open. */
export const runUploads = Effect.gen(function* () {
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const { t } = (yield* currentTranslations)();
      const { waiting } = yield* Atom.get(uploadsAtom);
      const cancelled = t("hooks.upload")("cancelled");
      yield* Effect.forEach(waiting, (file) => uploadFails(file, cancelled), {
        discard: true,
      });
      yield* Atom.set(uploadsAtom, NONE);
    })
  );
  yield* Atom.toStream(uploadsAtom).pipe(
    // Read again: what a run already took may still be on its way here.
    Stream.mapEffect(() => Atom.get(uploadsAtom)),
    Stream.filter(({ waiting }) => waiting.length > 0),
    Stream.runForEach(() => uploadWaiting),
    Effect.forkScoped
  );
});
