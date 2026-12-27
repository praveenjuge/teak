import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { smartQueryProps } from "@/components/folders/smartQueryProps";
import type { LibraryHeaderEvent } from "@/components/library/LibraryHeader";
import type {
  FilterChip,
  suggestionIcons,
} from "@/components/search/filterChips";
import { searchFilterChips } from "@/components/search/searchFilterChips";
import {
  buildSearchSuggestions,
  continuesOperator,
  currentSearchToken,
  type SearchSuggestion,
  searchSuggestionGroupLabel,
} from "@/components/search/searchSuggestions";
import {
  pickView,
  type ViewMenuOptions,
  viewMenuProps,
} from "@/components/search/viewMenuProps";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom } from "@/lib/appStore/ui";
import type { makeSearch } from "@/lib/cardsSearch";
import { clipFolderName } from "@/lib/clipFolderName";
import { type FolderSummary, manualFolders } from "@/lib/folders";
import { type Translations, translationsAtom } from "@/lib/i18n";
import {
  type LibraryView,
  libraryViewLabel,
  libraryViewSearchPlaceholder,
} from "@/lib/libraryViews";
import { cardQueries } from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import { tagQueries } from "@/lib/queries/tags";
import type { LibrarySort } from "@/lib/searchUrlState";
import { sidebarAtom } from "@/lib/sidebarAtom";
import { requestTagSummaryAtom } from "@/lib/tagSummaryRequest";
import type { ShownSearch } from "./results";

/** The page, as its header needs it. */
export interface HeaderPage {
  readonly folder: FolderSummary | null | undefined;
  readonly folderNames: ReadonlySet<string> | undefined;
  readonly inFolder: boolean;
  readonly revisit: "empty" | "ready" | undefined;
  readonly saves: boolean;
  readonly search: ShownSearch;
  readonly similarTitle: string | undefined;
  readonly smartQuery: string | undefined;
  readonly trash: boolean;
  readonly view: LibraryView;
}

/** What the header asks for that isn't the search's own. */
export interface HeaderDoors {
  readonly editFolder: () => void;
  readonly pickNew: (value: "newNote" | "recordAudio" | "uploadFiles") => void;
  readonly saveSearch: () => void;
}

const MAX_INLINE_CHIPS = 3;
const MAX_INLINE_CHIPS_PHONE = 1;

const tagsAtom = queryAtom(tagQueries.summary({}));
const foldersAtom = queryAtom(folderQueries.list());
const sitesAtom = queryAtom(cardQueries.topSites({ limit: 20 }));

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
      return value === "archived" ||
        value === "done" ||
        value === "todo" ||
        value === "gone"
        ? value
        : "is";
    }
    default:
      return key;
  }
};

const chipTitle = (
  { excluded, label, prefix }: FilterChip,
  { t: words }: Translations
): string => {
  const t = words("search.bar");
  if (prefix) {
    return t(excluded ? "chipTitleExcluded" : "chipTitle", { label, prefix });
  }
  return excluded ? t("chipTitleExcludedNoPrefix", { label }) : label;
};

/** A library page's header: what it shows, and what its events do. */
export const makeHeader = (
  registry: AtomRegistry.AtomRegistry,
  pageAtom: Atom.Atom<HeaderPage>,
  search: ReturnType<typeof makeSearch>,
  setSort: (sort: LibrarySort) => void
) => {
  // What completes a filter is read once someone goes to the search.
  const activeAtom = Atom.make(
    registry.get(search.draftAtom).qualifierChips.length > 0
  ).pipe(Atom.keepAlive);
  const sourcesAtom = Atom.make((get) => {
    if (!get(activeAtom)) {
      return {};
    }
    const summary = dataOf(get(tagsAtom));
    // Someone who never opened Tags has no summary yet: ask for it, as Tags
    // does, and the reads that follow a write pick it up once it's built.
    if (summary === null) {
      get(requestTagSummaryAtom);
    }
    const folders = dataOf(get(foldersAtom));
    return {
      folders: folders && manualFolders(folders),
      sites: dataOf(get(sitesAtom)),
      tags: summary?.items,
    };
  });

  const suggestionsAtom = Atom.make((get) => {
    const { searchQuery } = get(pageAtom).search.searchState;
    const { intl: locale, t } = get(translationsAtom);
    const { start, token } = currentSearchToken(searchQuery);
    return buildSearchSuggestions(token, get(sourcesAtom), {
      // OR is offered only after a word in the box: a pill can't be its left
      // side, since Enter turns the box into pills of its own.
      afterWord: searchQuery.slice(0, start).trim() !== "",
      locale,
      t: t("search"),
      types: t("cards.types"),
    });
  });
  const chipsAtom = Atom.make((get) => {
    const { folderNames, search: shown, similarTitle } = get(pageAtom);
    const { intl, locale, t } = get(translationsAtom);
    return searchFilterChips(
      {
        ...shown.searchState,
        onRemoveFilter: search.removeFilter,
        onRemoveHexFilter: search.removeHex,
        onRemoveHueFilter: search.removeHue,
        onRemoveKeyword: search.removeKeyword,
        onRemoveQualifier: search.removeQualifier,
        onRemoveStyleFilter: search.removeStyle,
        onRemoveTagFilter: search.removeTag,
        onRemoveTimeFilter: () => search.setTimeFilter(null),
        similarAnchorTitle: similarTitle,
      },
      {
        english: locale === "en",
        folderNames,
        locale: intl,
        t: t("search"),
        tDates: t("search.dates"),
        types: t("cards.types"),
      }
    );
  });

  const viewMenu = (page: HeaderPage, save: () => void): ViewMenuOptions => {
    const { filterTags } = page.search.searchState;
    return {
      activeTypes: filterTags,
      canSortByRelevance: page.search.canSortByRelevance,
      onClearTypes: () => {
        for (const type of filterTags) {
          search.removeFilter(type);
        }
      },
      onSaveSearch: page.saves ? save : undefined,
      onSortChange: setSort,
      onToggleType: search.toggleFilter,
      revisit: page.revisit,
      sort: page.search.librarySort,
    };
  };

  const headerAtom = Atom.make((get) => {
    const page = get(pageAtom);
    const { folder, folderNames, inFolder, smartQuery, view } = page;
    const translations = get(translationsAtom);
    const { t } = translations;
    const views = t("lib.libraryViews");
    const bar = t("search.bar");
    const { searchQuery } = page.search.searchState;
    const all = get(chipsAtom);
    const chips = all.map(
      ({ ariaLabel, dashed, excluded, icon, key, label, prefix }, at) => ({
        ariaLabel,
        dashed,
        excluded,
        icon,
        key,
        label,
        prefix,
        title: chipTitle(all[at] as FilterChip, translations),
      })
    );
    const inline = get(sidebarAtom)?.isMobile
      ? MAX_INLINE_CHIPS_PHONE
      : MAX_INLINE_CHIPS;
    const { completingValue, suggestions } = get(suggestionsAtom);
    let placeholder = libraryViewSearchPlaceholder(view, views);
    if (inFolder) {
      const words = t("screens.cards");
      placeholder = folder
        ? words("searchFolder", { folder: clipFolderName(folder.name) })
        : words("searchThisFolder");
    }
    return {
      folder: inFolder ? folder : undefined,
      search:
        inFolder && folder === null
          ? null
          : {
              field: {
                chips: chips.slice(0, inline),
                clear:
                  chips.length > 0 || searchQuery.length > 0
                    ? bar("clearAll")
                    : null,
                completing: completingValue,
                formLabel: bar("formLabel"),
                groups: [...Map.groupBy(suggestions, ({ group }) => group)].map(
                  ([group, items]) => ({
                    heading: searchSuggestionGroupLabel(group, t("search")),
                    items: items.map((suggestion) => ({
                      complete: suggestion.complete,
                      detail: suggestion.detail,
                      icon: suggestionIcon(suggestion),
                      id: suggestion.id,
                      label: suggestion.label,
                    })),
                  })
                ),
                locked:
                  smartQuery === undefined
                    ? null
                    : smartQueryProps(
                        {
                          className: "max-w-[45%] shrink-0",
                          folderNames,
                          inline: true,
                          query: smartQuery,
                        },
                        t
                      ),
                overflow: chips.slice(inline),
                overflowLabel: bar("moreFilters", {
                  count: Math.max(0, chips.length - inline),
                }),
                placeholder,
                query: searchQuery,
                suggestionsLabel: bar("suggestions"),
              },
              reshuffle:
                page.search.librarySort === "shuffle"
                  ? t("search")("viewMenu.reshuffle")
                  : null,
              view: viewMenuProps(
                viewMenu(page, () => undefined),
                t("search"),
                t("cards.types")
              ),
            },
      title: inFolder ? null : libraryViewLabel(view, views),
      trash: page.trash,
    };
  });

  const accept = (suggestion: SearchSuggestion) => {
    const { searchQuery } = registry.get(pageAtom).search.searchState;
    const before = searchQuery.slice(0, currentSearchToken(searchQuery).start);
    if (suggestion.complete && continuesOperator(before)) {
      search.type(`${before}${suggestion.insert} `);
    } else if (suggestion.complete) {
      // First out of the box, so the half-typed filter never joins the chips.
      search.type(before.trimEnd());
      search.addQualifier(suggestion.insert);
    } else {
      search.type(`${before}${suggestion.insert}`);
    }
  };

  /** Does what the header asks for. */
  const onHeader = (
    event: typeof LibraryHeaderEvent.Type,
    doors: HeaderDoors
  ) => {
    switch (event._tag) {
      case "Query":
        search.type(event.value);
        break;
      case "Pick": {
        const picked = registry
          .get(suggestionsAtom)
          .suggestions.find(({ id }) => id === event.id);
        if (picked) {
          accept(picked);
        }
        break;
      }
      case "Remove":
        registry
          .get(chipsAtom)
          .find(({ key }) => key === event.key)
          ?.onRemove();
        break;
      case "Clear":
        search.clear();
        search.type("");
        break;
      case "Enter":
        search.enter();
        break;
      case "Backspace":
        search.backspace();
        break;
      case "Focus":
        registry.set(activeAtom, true);
        break;
      case "Reshuffled":
        search.reshuffle();
        break;
      case "PickedView":
        pickView(
          event.value,
          viewMenu(registry.get(pageAtom), doors.saveSearch)
        );
        break;
      case "PickedNew":
        doors.pickNew(event.value);
        break;
      default:
        doors.editFolder();
    }
  };

  return { headerAtom, onHeader };
};
