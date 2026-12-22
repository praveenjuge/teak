import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import type { AppServices } from "@/lib/appStore/ui";
import { currentTranslations } from "@/lib/i18n";
import { fire, listen } from "@/lib/scoped";
import {
  dataTransferHasFiles,
  extractFilesFromDataTransfer,
  isBlockedDropTarget,
} from "@/lib/upload/fileDrop";
import { enqueueFiles } from "@/lib/upload/uploads";

/** Files are being dragged over the page. */
export const draggingFilesAtom = Atom.make(false).pipe(Atom.keepAlive);

type PasteClaim = (event: ClipboardEvent) => boolean;
const pasteClaims: PasteClaim[] = [];

/**
 * Offers each paste to `claim` before it uploads; true keeps it. The latest
 * claim is the one asked. Returns what gives it up.
 */
export const claimPaste = (claim: PasteClaim) => {
  pasteClaims.push(claim);
  return () => {
    const index = pasteClaims.lastIndexOf(claim);
    if (index >= 0) {
      pasteClaims.splice(index, 1);
    }
  };
};

/** Uploads files dropped or pasted anywhere on the page. */
export const runFileDropZone = Effect.gen(function* () {
  const services = yield* Effect.context<AppServices>();
  const translations = yield* currentTranslations;
  const run = (effect: Effect.Effect<void, never, AppServices>) =>
    fire(Effect.provideContext(effect, services));
  const refuse = (reason: "foldersNotSupported" | "offline", id: string) =>
    toast.error(translations().t("providers.fileDrop")(reason), {
      ...MANUAL_CLOSE_TOAST_OPTIONS,
      id,
    });
  const upload = (files: File[]) => {
    if (files.length === 0) {
      return;
    }
    if (navigator.onLine) {
      run(enqueueFiles(files));
    } else {
      refuse("offline", "upload-queue-offline");
    }
  };

  // How many elements the drag is inside, since each one entered also has the
  // one around it left.
  let depth = 0;
  const setDepth = (next: number) => {
    depth = Math.max(0, next);
    run(Atom.set(draggingFilesAtom, depth > 0));
  };
  // A blocked target never counts, entering or leaving.
  const takes = (event: DragEvent) =>
    dataTransferHasFiles(event.dataTransfer) &&
    !isBlockedDropTarget(event.target);

  yield* Effect.addFinalizer(() => Atom.set(draggingFilesAtom, false));
  yield* listen(document, "dragenter", (event: DragEvent) => {
    if (takes(event)) {
      event.preventDefault();
      setDepth(depth + 1);
    }
  });
  yield* listen(document, "dragover", (event: DragEvent) => {
    if (takes(event)) {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    }
  });
  yield* listen(document, "dragleave", (event: DragEvent) => {
    if (takes(event)) {
      setDepth(depth - 1);
    }
  });
  yield* listen(document, "dragend", () => setDepth(0));
  yield* listen(document, "drop", (event: DragEvent) => {
    if (!dataTransferHasFiles(event.dataTransfer)) {
      return;
    }
    setDepth(0);
    if (isBlockedDropTarget(event.target)) {
      return;
    }
    event.preventDefault();
    const { files, rejectedFolder } = extractFilesFromDataTransfer(
      event.dataTransfer
    );
    if (rejectedFolder) {
      refuse("foldersNotSupported", "upload-queue-folder");
    }
    upload(files);
  });
  yield* listen(document, "paste", (event: ClipboardEvent) => {
    if (
      pasteClaims.at(-1)?.(event) ||
      !dataTransferHasFiles(event.clipboardData) ||
      isBlockedDropTarget(event.target)
    ) {
      return;
    }
    const { files } = extractFilesFromDataTransfer(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      upload(files);
    }
  });
});
