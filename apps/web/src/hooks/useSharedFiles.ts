import { useTranslations } from "@teak/i18n/react";
import { Effect, Option } from "effect";
import { useRef } from "react";
import { useGlobalFileDrop } from "@/components/providers/GlobalFileDropProvider";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import { useScoped } from "@/lib/scoped";
import { discardSharedFiles, takeSharedFiles } from "@/lib/share/sharedFiles";
import { readNow, removeNow, storedKey, Text, writeNow } from "@/lib/storage";

// The share sheet opens the installed app in its own window. Any other page
// can also post a form to `/share`, so outside that window the files wait
// for the person to say they meant to save them.
const isInstalledAppWindow = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(display-mode: standalone)").matches === true;

const shareStorage = () => (typeof caches === "undefined" ? undefined : caches);

// The library drops `share=<id>` from the address as it opens, so a share
// that waits for Save is remembered for this tab, where a reload finds it.
const pendingShare = storedKey("session", "teak:pending-share", Text);

const readPendingShare = (): string | null =>
  Option.getOrNull(readNow(pendingShare));

// Without storage, a reload before Save loses the share.
const rememberPendingShare = (id: string | null) => {
  if (id) {
    writeNow(pendingShare, id);
  } else {
    removeNow(pendingShare);
  }
};

const settleShare = (storage: CacheStorage | undefined, id: string) => {
  rememberPendingShare(null);
  discardSharedFiles(storage, id).catch(() => undefined);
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
    // Taken once: the share is handled even if this screen moves on.
    return Effect.tryPromise(() =>
      takeSharedFiles(storage, shareId, { keep: ask })
    ).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((files) => Effect.sync(() => offer(files))),
      Effect.forkDetach
    );
  }, [id, fileDrop, t, tc]);
}
