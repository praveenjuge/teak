import { Effect, Option } from "effect";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import type { AppServices } from "@/lib/appStore/ui";
import { currentTranslations } from "@/lib/i18n";
import { fire } from "@/lib/scoped";

import { readNow, removeNow, storedKey, Text, writeNow } from "@/lib/storage";
import { enqueueFiles } from "@/lib/upload/uploads";
import { discardSharedFiles, takeSharedFiles } from "./sharedFiles";

const isInstalledAppWindow = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(display-mode: standalone)").matches === true;

const shareStorage = () => (typeof caches === "undefined" ? undefined : caches);

const pendingShare = storedKey("session", "teak:pending-share", Text);

const readPendingShare = (): string | null =>
  Option.getOrNull(readNow(pendingShare));

const rememberPendingShare = (id: string | null) => {
  if (id) {
    writeNow(pendingShare, id);
  } else {
    removeNow(pendingShare);
  }
};

const offerSharedFiles = (shareId: string) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<AppServices>();
    const { t: words } = (yield* currentTranslations)();
    const t = words("providers.fileDrop");
    const storage = shareStorage();
    const ask = !isInstalledAppWindow();
    const files = yield* takeSharedFiles(storage, shareId, { keep: ask }).pipe(
      Effect.orElseSucceed(() => null)
    );
    if (!files) {
      rememberPendingShare(null);
      toast.error(t("sharedFilesMissing"));
      return;
    }
    if (!ask) {
      yield* enqueueFiles(files);
      return;
    }
    rememberPendingShare(shareId);
    const settle = () => {
      rememberPendingShare(null);
      fire(Effect.ignore(discardSharedFiles(storage, shareId)));
    };
    toast(t("sharedFilesConfirm", { count: files.length }), {
      ...MANUAL_CLOSE_TOAST_OPTIONS,
      action: {
        label: words("common")("save"),
        onClick: () => {
          settle();
          fire(Effect.provideContext(enqueueFiles(files), services));
        },
      },
      id: `shared-files-${shareId}`,
      onDismiss: settle,
    });
  });

/**
 * Takes in the files another app shared, named by the page's address, or the
 * ones someone was asked about before the page reloaded.
 */
export const takeSharedFilesFor = (id: string | null) =>
  Effect.suspend(() => {
    const shareId = id ?? readPendingShare();
    return shareId
      ? Effect.asVoid(Effect.forkDetach(offerSharedFiles(shareId)))
      : Effect.void;
  });
