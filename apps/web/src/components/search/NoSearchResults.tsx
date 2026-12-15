import { useTranslations } from "@teak/i18n/react";
import { X } from "vadivam-react";
import { Button } from "@/components/ui/button";

export interface RemovableSearchChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export interface NoSearchResultsProps {
  chips: readonly RemovableSearchChip[];
  /** Something other than the words narrows the search, so clearing it clears filters. */
  hasFilters: boolean;
  onClearAll: () => void;
  onSaveAsNote?: () => void;
  onSearchEverything?: () => void;
  onUseSuggestion?: (search: string) => void;
  query: string;
  /** A save from "Save as a note" is in flight, so it can't start twice. */
  savingNote?: boolean;
  suggestion?: string | null;
  todo?: boolean;
}

export function NoSearchResults({
  chips,
  hasFilters,
  onClearAll,
  onSaveAsNote,
  onSearchEverything,
  onUseSuggestion,
  query,
  savingNote = false,
  suggestion,
  todo = false,
}: NoSearchResultsProps) {
  const t = useTranslations("search.results");
  const tCards = useTranslations("screens.cards");
  let message = tCards("noFilterMatches");
  if (todo) {
    message = tCards("nothingLeftToDo");
  } else if (query) {
    message = t("noMatchesFor", { query });
  }
  return (
    <div className="space-y-4 py-12 text-center">
      <p className="text-muted-foreground break-words" dir="auto">
        {message}
      </p>
      {suggestion && onUseSuggestion ? (
        <p className="text-sm">
          {t.rich("didYouMean", {
            suggestion,
            link: (chunks) => (
              <Button
                className="h-auto p-0 font-medium"
                dir="auto"
                onClick={() => onUseSuggestion(suggestion)}
                type="button"
                variant="link"
              >
                {chunks}
              </Button>
            ),
          })}
        </p>
      ) : null}
      {chips.length > 1 ? (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs">{t("tryRemoving")}</p>
          <ul
            aria-label={t("filtersLabel")}
            className="flex flex-wrap justify-center gap-1.5"
          >
            {chips.map((chip) => (
              <li key={chip.key}>
                <Button
                  aria-label={t("removeFilter", { label: chip.label })}
                  className="h-7 max-w-72 gap-1 px-2 text-xs"
                  onClick={chip.onRemove}
                  title={chip.label}
                  type="button"
                  variant="outline"
                >
                  <span className="truncate" dir="auto">
                    {chip.label}
                  </span>
                  <X aria-hidden="true" className="size-3 opacity-60" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap justify-center gap-2">
        {onSaveAsNote ? (
          <Button disabled={savingNote} onClick={onSaveAsNote} type="button">
            {t("saveAsNote")}
          </Button>
        ) : null}
        {onSearchEverything ? (
          <Button onClick={onSearchEverything} type="button">
            {t("searchEverything")}
          </Button>
        ) : null}
        <Button onClick={onClearAll} type="button" variant="outline">
          {query && !hasFilters
            ? tCards("clearSearch")
            : tCards("clearFilters")}
        </Button>
      </div>
    </div>
  );
}
