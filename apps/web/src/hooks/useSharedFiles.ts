import { useTranslations } from "@teak/i18n/react";
import { Effect, Option } from "effect";
import { useRef } from "react";
import { useGlobalFileDrop } from "@/components/providers/GlobalFileDropProvider";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import { fire, useScoped } from "@/lib/scoped";
import { discardSharedFiles, takeSharedFiles } from "@/lib/share/sharedFiles";
import { readNow, removeNow, storedKey, Text, writeNow } from "@/lib/storage";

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

const settleShare = (storage: CacheStorage | undefined, id: string) => {
  rememberPendingShare(null);
  fire(Effect.ignore(discardSharedFiles(storage, id)));
};

export function useSharedFiles(id: string | null) {
  const t = useTranslations("providers.fileDrop");
  const tc = useTranslations("common");
  const fileDrop = useGlobalFileDrop();
  const handled = useRef<string | null>(null);

  useScoped(() => {
    const shareId = id ?? readPendingShare();
    if (!(shareId && fileDrop) || handled.current === shareId) {
      return Effect.void;
    }
    handled.current = shareId;
    const storage = shareStorage();
    const ask = !isInstalledAppWindow();
    const offer = (files: File[] | null) => {
      if (!files) {
        rememberPendingShare(null);
        toast.error(t("sharedFilesMissing"));
        return;
      }
      if (!ask) {
        fileDrop.enqueueFiles(files);
        return;
      }
      rememberPendingShare(shareId);
      const settle = () => settleShare(storage, shareId);
      toast(t("sharedFilesConfirm", { count: files.length }), {
        ...MANUAL_CLOSE_TOAST_OPTIONS,
        action: {
          label: tc("save"),
          onClick: () => {
            settle();
            fileDrop.enqueueFiles(files);
          },
        },
        id: `shared-files-${shareId}`,
        onDismiss: settle,
      });
    };
    return takeSharedFiles(storage, shareId, { keep: ask }).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((files) => Effect.sync(() => offer(files))),
      Effect.forkDetach
    );
  }, [id, fileDrop, t, tc]);
}
