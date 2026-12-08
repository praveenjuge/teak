import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { getReprocessErrorMessage } from "../lib/reprocessError";

export function useReprocessCard() {
  const t = useTranslations("hooks.reprocess");
  const tl = useTranslations("lib.reprocess");
  const errors = useTranslations("errors");
  const reprocessCard = useMutation(v1Mutation("refreshCard")).mutateAsync;
  const inFlight = useRef(new Set<string>());
  const [pendingCardId, setPendingCardId] = useState<string | null>(null);

  const reprocess = useCallback(
    async (cardId: string) => {
      if (inFlight.current.has(cardId)) {
        return;
      }
      inFlight.current.add(cardId);
      setPendingCardId(cardId);
      try {
        // A refusal (in Trash, too often) answers an error with its message.
        await reprocessCard({ params: { cardId } });
        toast.success(t("started"));
      } catch (error) {
        toast.error(getReprocessErrorMessage(error, tl, errors));
      } finally {
        inFlight.current.delete(cardId);
        setPendingCardId((current) => (current === cardId ? null : current));
      }
    },
    [errors, reprocessCard, t, tl]
  );

  return { pendingCardId, reprocess };
}
