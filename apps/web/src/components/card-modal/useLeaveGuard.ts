import { Effect } from "effect";
import { useCallback, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { useScoped } from "@/lib/scoped";

export const EMPTY_CONTENT_TOAST_ID = "card-empty-content";

export function useLeaveGuard({
  cardId,
  discardNotice,
  hasUnsavedChanges,
  saveChanges,
}: {
  cardId?: string | null;
  discardNotice?: string | null;
  hasUnsavedChanges: boolean;
  saveChanges: (options: { silent: boolean }) => Promise<boolean>;
}) {
  const failedLeaveRef = useRef<{ cardId?: string | null } | null>(null);

  useScoped(
    () =>
      Effect.sync(() => {
        if (!hasUnsavedChanges) {
          failedLeaveRef.current = null;
        }
      }),
    [hasUnsavedChanges]
  );

  const noteEdit = useCallback(() => {
    failedLeaveRef.current = null;
  }, []);

  const readyToLeave = useCallback(
    () =>
      Effect.gen(function* () {
        let ready = true;
        if (hasUnsavedChanges && failedLeaveRef.current?.cardId !== cardId) {
          ready = yield* Effect.promise(() => saveChanges({ silent: true }));
          failedLeaveRef.current = ready ? null : { cardId };
        }
        if (ready && discardNotice) {
          toast(discardNotice, { id: EMPTY_CONTENT_TOAST_ID });
        }
        return ready;
      }),
    [cardId, discardNotice, hasUnsavedChanges, saveChanges]
  );

  return { noteEdit, readyToLeave };
}
