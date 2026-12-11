import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { fire } from "@/lib/scoped";
import { getReprocessErrorMessage } from "../lib/reprocessError";

export function useReprocessCard() {
  const t = useTranslations("hooks.reprocess");
  const tl = useTranslations("lib.reprocess");
  const errors = useTranslations("errors");
  const reprocessCard = useMutation(v1Mutation("refreshCard")).run;
  const inFlight = useRef(new Set<string>());
  const [pendingCardId, setPendingCardId] = useState<string | null>(null);

  const reprocess = useCallback(
    (cardId: string) => {
      if (inFlight.current.has(cardId)) {
        return;
      }
      inFlight.current.add(cardId);
      setPendingCardId(cardId);
      fire(
        // A refusal (in Trash, too often) answers an error with its message.
        reprocessCard({ params: { cardId } }).pipe(
          Effect.match({
            onFailure: (error) =>
              toast.error(getReprocessErrorMessage(error, tl, errors)),
            onSuccess: () => toast.success(t("started")),
          }),
          Effect.ensuring(
            Effect.sync(() => {
              inFlight.current.delete(cardId);
              setPendingCardId((current) =>
                current === cardId ? null : current
              );
            })
          )
        )
      );
    },
    [errors, reprocessCard, t, tl]
  );

  return { pendingCardId, reprocess };
}
