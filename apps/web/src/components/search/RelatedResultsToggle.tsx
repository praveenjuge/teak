import { useTranslations } from "@teak/i18n/react";
import { Button } from "@/components/ui/button";

export interface RelatedResultsToggleProps {
  onShowRelatedChange: (show: boolean) => void;
  showRelated: boolean;
}

/** Shows or hides the cards a search found by meaning only. */
export function RelatedResultsToggle({
  onShowRelatedChange,
  showRelated,
}: RelatedResultsToggleProps) {
  const t = useTranslations("search.results");
  return (
    <div className="mb-3 flex min-h-7 items-center">
      <Button
        aria-pressed={!showRelated}
        className="text-muted-foreground h-7 px-2"
        onClick={() => onShowRelatedChange(!showRelated)}
        size="sm"
        type="button"
        variant="ghost"
      >
        {showRelated ? t("hideRelated") : t("showRelated")}
      </Button>
    </div>
  );
}
