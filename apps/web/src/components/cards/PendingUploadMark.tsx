import { useTranslations } from "@teak/i18n/react";
import type { MouseEvent } from "react";
import { useSyncExternalStore } from "react";
import { CircleExclamationPoint, LoaderCircle } from "vadivam";
import { Button } from "@/components/ui/button";
import { IconSvg } from "@/components/ui/IconSvg";
import {
  type PendingUpload,
  pendingUploads,
} from "../../lib/upload/pendingUploads";

const nothing = () => undefined;

/** A card still saving: its file's upload, when it's one, or undefined. */
export function usePendingUpload(cardId: string): PendingUpload | undefined {
  return useSyncExternalStore(
    pendingUploads.subscribe,
    () => pendingUploads.entry(cardId),
    nothing
  );
}

const quietly =
  (action: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    action();
  };

/**
 * Over a file card whose upload failed: why, with Retry and Remove. It sits
 * beside the card, not in it, since the card itself can't be pressed yet.
 */
export function PendingUploadFailure({
  cardId,
  reason,
}: {
  cardId: string;
  reason: string;
}) {
  const t = useTranslations("cards.pendingUpload");
  return (
    <div className="bg-background/85 absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl p-3 text-center">
      <p
        className="text-destructive flex items-center gap-1.5 text-sm font-medium"
        role="alert"
        title={reason}
      >
        <IconSvg aria-hidden className="size-4" icon={CircleExclamationPoint} />
        {t("failed")}
      </p>
      <div className="flex gap-2">
        <Button
          onClick={quietly(() => pendingUploads.retry(cardId))}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("retry")}
        </Button>
        <Button
          onClick={quietly(() => pendingUploads.remove(cardId))}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("remove")}
        </Button>
      </div>
    </div>
  );
}

/** Over a card that isn't saved yet: a spinner, and its upload's progress. */
export function PendingUploadMark({
  upload,
}: {
  upload: PendingUpload | undefined;
}) {
  const t = useTranslations("cards.pendingUpload");
  return (
    <>
      <div className="absolute inset-0 z-10 flex items-center justify-center">
        <IconSvg
          className="text-muted-foreground size-4 animate-spin"
          icon={LoaderCircle}
        />
      </div>
      {upload ? (
        <div
          aria-label={t("uploading", { percent: upload.progress })}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={upload.progress}
          className="bg-foreground/10 absolute inset-x-4 bottom-2 z-10 h-1 overflow-hidden rounded-full"
          role="progressbar"
        >
          <div
            className="bg-foreground/60 h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
            style={{ width: `${upload.progress}%` }}
          />
        </div>
      ) : null}
    </>
  );
}
