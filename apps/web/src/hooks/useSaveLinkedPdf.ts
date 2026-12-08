import { useMutation } from "@tanstack/react-query";
import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useUpgradeAction } from "@/hooks/useUpgradeAction";
import { v1Mutation } from "@/lib/appQueries";
import { isCardLimitError } from "@/lib/cardErrors";
import { type ErrorsTranslator, translateErrorKey } from "@/lib/serverErrors";

export type SavePdfTranslator = TeakTranslator<"hooks.savePdf">;

export const savePdfErrorMessage = (
  error: unknown,
  t: SavePdfTranslator,
  errors: ErrorsTranslator
): string => {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
  switch (code) {
    case "RATE_LIMITED":
      return translateErrorKey(errors, "pdfs.RATE_LIMITED");
    case "IN_PROGRESS":
      return translateErrorKey(errors, "pdfs.IN_PROGRESS");
    case "FILE_TOO_LARGE":
      return t("tooLarge");
    case "UNSUPPORTED_TYPE":
      return t("notPdf");
    default:
      return t("failed");
  }
};

const withoutCard = (cardIds: ReadonlySet<string>, cardId: string) => {
  const next = new Set(cardIds);
  next.delete(cardId);
  return next;
};

export function useSaveLinkedPdf(onOpenCard?: (cardId: string) => void) {
  const t = useTranslations("hooks.savePdf");
  const errors = useTranslations("errors");
  // Downloading the PDF can take a while: it runs at once, not in write
  // order.
  const savePdf = useMutation(
    v1Mutation("saveCardPdf", { ordered: false })
  ).mutateAsync;
  const { showUpgradeToast } = useUpgradeAction();
  const inFlight = useRef(new Set<string>());
  const [savingCardIds, setSavingCardIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  const save = useCallback(
    async (cardId: string) => {
      if (inFlight.current.has(cardId)) {
        return;
      }
      inFlight.current.add(cardId);
      setSavingCardIds((current) => new Set(current).add(cardId));
      try {
        const saved = await savePdf({ params: { cardId } });
        if (saved.created) {
          captureEvent("link_pdf_saved", { source: "panel" });
        }
        toast.success(saved.created ? t("saved") : t("alreadySaved"), {
          ...(onOpenCard
            ? {
                action: {
                  label: t("open"),
                  onClick: () => onOpenCard(saved.cardId),
                },
              }
            : {}),
        });
      } catch (error) {
        if (isCardLimitError(error)) {
          showUpgradeToast();
        } else {
          toast.error(savePdfErrorMessage(error, t, errors));
        }
      } finally {
        inFlight.current.delete(cardId);
        setSavingCardIds((current) => withoutCard(current, cardId));
      }
    },
    [errors, onOpenCard, savePdf, showUpgradeToast, t]
  );

  const isSaving = useCallback(
    (cardId: string) => savingCardIds.has(cardId),
    [savingCardIds]
  );

  return { isSaving, save };
}
