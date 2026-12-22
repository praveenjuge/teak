import { useIntlLocale, useTranslations, useUiLocale } from "@teak/i18n/react";
import type { CardType } from "@teak/shared/constants";
import { Effect } from "effect";
import { type ReactNode, useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { Search } from "vadivam";
import { Button } from "@/components/ui/button";
import { effectIsland } from "@/components/ui/EffectIsland";
import { IconSvg } from "@/components/ui/IconSvg";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/utils";
import type { LibrarySort } from "../../lib/searchUrlState";
import { PageHeader } from "../app-shell/PageHeader";
import { useSmartQueryChips } from "../folders/useSmartQueryChips";
import type { FilterChip, suggestionIcons } from "./filterChips";
import { type SearchFilters, searchFilterChips } from "./searchFilterChips";
import {
  buildSearchSuggestions,
  continuesOperator,
  currentSearchToken,
  type SearchSuggestion,
  type SearchSuggestionSources,
  searchSuggestionGroupLabel,
} from "./searchSuggestions";
import { ReshuffleButton, ViewMenu } from "./ViewMenu";

export interface SearchBarProps extends SearchFilters {
  canSortByRelevance?: boolean;
  HeaderActions?: ReactNode;
  leading?: ReactNode;
  /** A smart folder's own search, shown before the chips and never removable. */
  lockedQuery?: { folderNames?: ReadonlySet<string>; query: string };
  onActivate?: () => void;
  onAddQualifier?: (qualifier: string) => void;
  onBackspace: () => void;
  onClearAll: () => void;
  onEnter: () => void;
  onReshuffle?: () => void;
  onSaveSearch?: () => void;
  onSearchChange: (value: string) => void;
  onSortChange?: (sort: LibrarySort) => void;
  onToggleFilter?: (filter: CardType) => void;
  placeholder?: string;
  revisit?: "empty" | "ready";
  searchQuery: string;
  sort?: LibrarySort;
  suggestionSources?: SearchSuggestionSources;
  title?: ReactNode;
}

const SearchField = effectIsland({
  load: Effect.map(
    Effect.tryPromise(() => import("./SearchField")),
    (module) => module.SearchField
  ),
  server:
    import.meta.env.SSR || process.env.NODE_ENV === "test"
      ? {
          component: (await import("./SearchField")).SearchField,
          html: await import("effect/ui/html/HtmlServer"),
        }
      : undefined,
});

const MAX_INLINE_CHIPS = 3;
const MAX_INLINE_CHIPS_PHONE = 1;

const suggestionIcon = ({
  insert,
  key,
  type,
}: SearchSuggestion): keyof typeof suggestionIcons => {
  if (type) {
    return type;
  }
  switch (key) {
    case "OR":
      return "or";
    case "type":
      return "anyType";
    case "text":
      return "ocr";
    case "is": {
      const value = insert.replace(/^-?is:/, "");
      return value === "archived" || value === "done" || value === "todo"
        ? value
        : "is";
    }
    default:
      return key;
  }
};

const chipTitle = (
  { excluded, label, prefix }: FilterChip,
  t: ReturnType<typeof useTranslations<"search.bar">>
): string => {
  if (prefix) {
    return t(excluded ? "chipTitleExcluded" : "chipTitle", { label, prefix });
  }
  return excluded ? t("chipTitleExcludedNoPrefix", { label }) : label;
};

export function SearchBar(props: SearchBarProps) {
  const {
    canSortByRelevance,
    filterTags,
    HeaderActions,
    leading,
    lockedQuery,
    onActivate,
    onAddQualifier,
    onBackspace,
    onClearAll,
    onEnter,
    onRemoveFilter,
    onReshuffle,
    onSaveSearch,
    onSearchChange,
    onSortChange,
    onToggleFilter,
    placeholder,
    revisit,
    searchQuery,
    sort = "newest",
    suggestionSources,
    title,
  } = props;
  const t = useTranslations("search");
  const tBar = useTranslations("search.bar");
  const tc = useTranslations("common");
  const types = useTranslations("cards.types");
  const tDates = useTranslations("search.dates");
  const locale = useIntlLocale();
  const uiLocale = useUiLocale();
  const inputId = useId();
  const [mobileOpen, setMobileOpen] = useState(false);
  const isPhone = useIsMobile();
  const locked = useSmartQueryChips({
    className: "max-w-[45%] shrink-0",
    folderNames: lockedQuery?.folderNames,
    inline: true,
    query: lockedQuery?.query ?? "",
  });

  const { start: tokenStart, token } = currentSearchToken(searchQuery);
  // OR is offered only after a word in the box: a pill can't be its left
  // side, since Enter turns the box into pills of its own.
  const afterWord = searchQuery.slice(0, tokenStart).trim() !== "";
  const { suggestions, completingValue } = useMemo(
    () =>
      onAddQualifier
        ? buildSearchSuggestions(token, suggestionSources ?? {}, {
            afterWord,
            locale,
            t,
            types,
          })
        : { suggestions: [], completingValue: false },
    [afterWord, locale, onAddQualifier, suggestionSources, t, token, types]
  );
  const groups = useMemo(
    () =>
      [...Map.groupBy(suggestions, ({ group }) => group)].map(
        ([group, items]) => ({
          heading: searchSuggestionGroupLabel(group, t),
          items: items.map((suggestion) => ({
            complete: suggestion.complete,
            detail: suggestion.detail,
            icon: suggestionIcon(suggestion),
            id: suggestion.id,
            label: suggestion.label,
          })),
        })
      ),
    [suggestions, t]
  );

  const accept = (suggestion: SearchSuggestion) => {
    const before = searchQuery.slice(0, tokenStart);
    if (suggestion.complete && continuesOperator(before)) {
      onSearchChange(`${before}${suggestion.insert} `);
    } else if (suggestion.complete) {
      onAddQualifier?.(suggestion.insert);
      onSearchChange(before.trimEnd());
    } else {
      onSearchChange(`${before}${suggestion.insert}`);
    }
  };

  const folders = suggestionSources?.folders;
  const folderNames = useMemo(
    () =>
      folders && new Set(folders.map(({ name }) => name.trim().toLowerCase())),
    [folders]
  );
  const chips = searchFilterChips(props, {
    english: uiLocale === "en",
    folderNames,
    locale,
    t,
    tDates,
    types,
  });
  const chipRows = chips.map((chip) => ({
    ariaLabel: chip.ariaLabel,
    dashed: chip.dashed,
    excluded: chip.excluded,
    icon: chip.icon,
    key: chip.key,
    label: chip.label,
    prefix: chip.prefix,
    title: chipTitle(chip, tBar),
  }));
  const maxInlineChips = isPhone ? MAX_INLINE_CHIPS_PHONE : MAX_INLINE_CHIPS;
  const overflow = chipRows.slice(maxInlineChips);
  const canClear = chips.length > 0 || searchQuery.length > 0;
  const fieldShown = mobileOpen || canClear;

  return (
    <PageHeader
      actions={
        <>
          <Button
            aria-label={t("bar.open")}
            className={cn(
              "text-muted-foreground size-9 shrink-0 sm:hidden",
              fieldShown && "hidden"
            )}
            onClick={() => {
              // Phones raise the keyboard only for a focus inside the tap.
              flushSync(() => setMobileOpen(true));
              document.getElementById(inputId)?.focus();
            }}
            size="icon"
            type="button"
            variant="ghost"
          >
            <IconSvg className="size-4" icon={Search} />
          </Button>
          {mobileOpen ? (
            <Button
              className="text-muted-foreground h-9 shrink-0 px-2 sm:hidden"
              onClick={() => {
                setMobileOpen(false);
                onSearchChange("");
              }}
              onMouseDown={(event) => event.preventDefault()}
              type="button"
              variant="ghost"
            >
              {tc("cancel")}
            </Button>
          ) : null}
          {onSortChange && onReshuffle && sort === "shuffle" && (
            <div className={cn(mobileOpen && "max-sm:hidden")}>
              <ReshuffleButton onReshuffle={onReshuffle} />
            </div>
          )}
          {onToggleFilter || onSortChange ? (
            <div className={cn(mobileOpen && "max-sm:hidden")}>
              <ViewMenu
                activeTypes={filterTags}
                canSortByRelevance={canSortByRelevance}
                onClearTypes={() => {
                  for (const filter of filterTags) {
                    onRemoveFilter(filter);
                  }
                }}
                onSaveSearch={onSaveSearch}
                onSortChange={onSortChange}
                onToggleType={onToggleFilter}
                revisit={revisit}
                sort={sort}
              />
            </div>
          ) : null}
          {HeaderActions ? (
            <div className={cn("contents", mobileOpen && "max-sm:hidden")}>
              {HeaderActions}
            </div>
          ) : null}
        </>
      }
      leading={
        leading ? (
          <div className={cn("contents", mobileOpen && "max-sm:hidden")}>
            {leading}
          </div>
        ) : undefined
      }
      title={
        title ? (
          <div className={cn("contents", fieldShown && "max-sm:hidden")}>
            {title}
          </div>
        ) : undefined
      }
    >
      <div
        className={cn(
          "relative min-h-9 min-w-0 flex-1",
          !fieldShown && "max-sm:hidden"
        )}
      >
        <SearchField
          onEmit={(event) => {
            switch (event._tag) {
              case "Query":
                // Before the next key: a field shows only the words its
                // owner already holds.
                flushSync(() => onSearchChange(event.value));
                break;
              case "Pick": {
                const picked = suggestions.find(({ id }) => id === event.id);
                if (picked) {
                  accept(picked);
                }
                break;
              }
              case "Remove":
                chips.find(({ key }) => key === event.key)?.onRemove();
                break;
              case "Clear":
                onClearAll();
                onSearchChange("");
                break;
              case "Enter":
                onEnter();
                break;
              case "Backspace":
                onBackspace();
                break;
              case "Focus":
                onActivate?.();
                break;
              default:
                break;
            }
          }}
          props={{
            chips: chipRows.slice(0, maxInlineChips),
            clear: canClear ? tBar("clearAll") : null,
            completing: completingValue,
            formLabel: tBar("formLabel"),
            groups,
            id: inputId,
            locked: lockedQuery ? locked : null,
            overflow,
            overflowLabel: tBar("moreFilters", { count: overflow.length }),
            placeholder: placeholder ?? tBar("placeholder"),
            query: searchQuery,
            suggestionsLabel: tBar("suggestions"),
          }}
        />
      </div>
    </PageHeader>
  );
}
