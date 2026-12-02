import { captureClientException } from "@teak/convex/shared/clientTelemetry";
import { useTranslations } from "@teak/i18n/react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { failedFunctionOf } from "@/lib/appApi";
import { RetryableQueryBoundary } from "../components/feedback/RetryableQueryBoundary";

interface CardsReadBoundaryProps {
  children: (retryKey: string | undefined) => ReactNode;
  headerLeading?: ReactNode;
  resetKey: string;
}

/** A failure of the cards read itself, of any kind. */
export const isCardsReadError = (error: unknown): boolean =>
  failedFunctionOf(error) === "cards:searchCardsPaginated";

export function CardsReadBoundary({
  children,
  headerLeading,
  resetKey,
}: CardsReadBoundaryProps) {
  const t = useTranslations("screens.cards");
  const tc = useTranslations("common");
  return (
    <RetryableQueryBoundary
      catches={isCardsReadError}
      fallback={(retry) => (
        <>
          {headerLeading ? (
            <div className="flex h-12 items-center">{headerLeading}</div>
          ) : null}
          <div className="space-y-4 py-12 text-center" role="alert">
            <p className="text-muted-foreground">{t("loadFailed")}</p>
            <Button onClick={retry} variant="outline">
              {tc("tryAgain")}
            </Button>
          </div>
        </>
      )}
      onCatch={(error) =>
        captureClientException(error, { "ui.boundary": "cards" })
      }
      resetKey={resetKey}
    >
      {children}
    </RetryableQueryBoundary>
  );
}
