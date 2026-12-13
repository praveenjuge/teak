import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { Button } from "@/components/ui/button";

export interface SearchResultsSummaryProps {
  exactCount: number;
  hasMore: boolean;
  onShowRelatedChange: (show: boolean) => void;
  relatedCount: number;
  showRelated: boolean;
}

export function SearchResultsSummary({
  exactCount,
  hasMore,
  onShowRelatedChange,
  relatedCount,
  showRelated,
}: SearchResultsSummaryProps) {
  const t = useTranslations("search.results");
  const locale = useIntlLocale();
  const matches = hasMore
    ? t("matchesMore", { count: exactCount.toLocaleString(locale) })
    : t("matches", { count: exactCount });
  const related =
    relatedCount > 0 ? t("related", { count: relatedCount }) : null;
  let summary = matches;
  if (related) {
    summary = exactCount === 0 ? related : `${matches} · ${related}`;
  }
  return (
    <div className="text-muted-foreground mb-3 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <p aria-atomic="true" aria-live="polite" role="status">
        {summary}
      </p>
      {relatedCount > 0 ? (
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
      ) : null}
    </div>
  );
}
