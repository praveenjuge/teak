import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useUpgradeAction } from "@/hooks/useUpgradeAction";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { isCardLimitError } from "@/lib/cardErrors";
import { fire } from "@/lib/scoped";
import { type ErrorsTranslator, translateErrorKey } from "@/lib/serverErrors";
import { refusalOf } from "@/lib/v1Errors";

export type SavePdfTranslator = TeakTranslator<"hooks.savePdf">;

export const savePdfErrorMessage = (
  error: unknown,
  t: SavePdfTranslator,
  errors: ErrorsTranslator
): string => {
  switch (refusalOf(error)?.code) {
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
  ).run;
  const { showUpgradeToast } = useUpgradeAction();
  const inFlight = useRef(new Set<string>());
  const [savingCardIds, setSavingCardIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  const save = useCallback(
    (cardId: string) => {
      if (inFlight.current.has(cardId)) {
        return;
      }
      inFlight.current.add(cardId);
      setSavingCardIds((current) => new Set(current).add(cardId));
      fire(
        savePdf({ params: { cardId } }).pipe(
          Effect.match({
            onFailure: (error) => {
              if (isCardLimitError(error)) {
                showUpgradeToast();
              } else {
                toast.error(savePdfErrorMessage(error, t, errors));
              }
            },
            onSuccess: (saved) => {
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
            },
          }),
          Effect.ensuring(
            Effect.sync(() => {
              inFlight.current.delete(cardId);
              setSavingCardIds((current) => withoutCard(current, cardId));
            })
          )
        )
      );
    },
    [errors, onOpenCard, savePdf, showUpgradeToast, t]
  );

  const isSaving = useCallback(
    (cardId: string) => savingCardIds.has(cardId),
    [savingCardIds]
  );

  return { isSaving, save };
}
