import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useCallback, useState } from "react";
import { fire, listen, useScoped } from "@/lib/scoped";
import { isSelectAllKey } from "../../lib/gridKeys";
import { isOverlayOpen, isTypingTarget } from "../../lib/keyboardShortcuts";
import { ConfirmDialog } from "../lazyDialogs";

/**
 * In selection mode ⌘A / Ctrl+A picks every card shown instead of the
 * page's text.
 */
export function useSelectAllCards(
  isSelectionMode: boolean,
  cardIds: () => readonly string[],
  select: (cardIds: Set<string>) => void
) {
  useScoped(() => {
    if (!isSelectionMode) {
      return Effect.void;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !isSelectAllKey(event) ||
        event.defaultPrevented ||
        isTypingTarget(event.target) ||
        isOverlayOpen()
      ) {
        return;
      }
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      select(new Set(cardIds()));
    };
    return listen(document, "keydown", onKeyDown);
  }, [cardIds, isSelectionMode, select]);
}

export function useBulkDeleteForever(
  onConfirm: (
    cardIds: string[]
  ) => Effect.Effect<{ failedIds: readonly string[] }, unknown> | undefined,
  onFailed: (...failedIds: string[]) => void
) {
  const tDialog = useTranslations("cards.deleteForeverDialog");
  const [cardIds, setCardIds] = useState<string[]>([]);
  const [open, setOpen] = useState(false);

  const request = useCallback((ids: string[]) => {
    if (ids.length > 0) {
      setCardIds(ids);
      setOpen(true);
    }
  }, []);

  const dialog = (
    <ConfirmDialog
      confirmLabel={tDialog("confirm")}
      description={tDialog("bulkDescription", { count: cardIds.length })}
      onConfirm={() => {
        setOpen(false);
        const deleting = onConfirm(cardIds);
        if (deleting) {
          fire(
            deleting.pipe(
              Effect.map(({ failedIds }) => failedIds),
              Effect.orElseSucceed(() => cardIds),
              Effect.tap((failedIds) =>
                Effect.sync(() => {
                  if (failedIds.length > 0) {
                    onFailed(...failedIds);
                  }
                })
              )
            )
          );
        }
      }}
      onOpenChange={setOpen}
      open={open}
      title={tDialog("bulkTitle", { count: cardIds.length })}
    />
  );

  return { dialog, request };
}
