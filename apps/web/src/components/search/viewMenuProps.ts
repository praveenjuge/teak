import type { TeakTranslator } from "@teak/shared/i18n";
import { type CardType, cardTypes, isCardType } from "@teak/shared/constants";
import {
  CARD_LIST_SORTS,
  CARD_ORDER_SORTS,
  isCardOrderSort,
} from "@teak/shared/search/sort";
import type { LibrarySort } from "../../lib/searchUrlState";
import type { CardTypesTranslator } from "../cards/cardTypeLabel";

export interface ViewMenuOptions {
  activeTypes: readonly CardType[];
  canSortByRelevance?: boolean;
  onClearTypes?: () => void;
  onSaveSearch?: () => void;
  onSortChange?: (sort: LibrarySort) => void;
  onToggleType?: (type: CardType) => void;
  revisit?: "empty" | "ready";
  sort: LibrarySort;
}

const viewMenuLabel = (
  activeTypes: readonly CardType[],
  sort: LibrarySort,
  t: TeakTranslator<"search">,
  types: CardTypesTranslator
): string => {
  const parts = activeTypes.map((type) => types(type));
  if (sort === "oldest") {
    parts.push(t("viewMenu.oldestFirstState"));
  } else if (sort === "shuffle") {
    parts.push(t("viewMenu.shuffledState"));
  } else if (sort === "revisit") {
    parts.push(t("viewMenu.revisitingState"));
  } else if (isCardOrderSort(sort)) {
    parts.push(t(`viewMenu.orderStates.${sort}`));
  }
  return parts.length > 0
    ? t("viewMenu.labelWithState", { state: parts.join(", ") })
    : t("viewMenu.label");
};

/** The View menu's rows and its button's name, in the app's language. */
export const viewMenuProps = (
  {
    activeTypes,
    canSortByRelevance,
    onClearTypes,
    onSaveSearch,
    onSortChange,
    onToggleType,
    revisit,
    sort,
  }: ViewMenuOptions,
  t: TeakTranslator<"search">,
  types: CardTypesTranslator
) => {
  const order: LibrarySort[] = [
    ...(canSortByRelevance ? (["relevance"] as const) : []),
    "newest",
    "oldest",
    ...CARD_ORDER_SORTS,
    "shuffle",
    ...(revisit ? (["revisit"] as const) : []),
  ];
  return {
    clear:
      onClearTypes && activeTypes.length > 0
        ? t("viewMenu.showAllTypes")
        : null,
    count: activeTypes.length,
    empty: t("viewMenu.nothingToRevisit"),
    label: viewMenuLabel(activeTypes, sort, t, types),
    ordered: sort !== "newest" && sort !== "relevance",
    save: onSaveSearch ? t("viewMenu.saveAsSmartFolder") : null,
    show: t("viewMenu.show"),
    sort: t("viewMenu.sort"),
    sorts: onSortChange
      ? order.map((value) => ({
          checked: sort === value,
          disabled: value === "revisit" && revisit === "empty",
          label: t(`viewMenu.sorts.${value}`),
          value,
        }))
      : [],
    title: t("viewMenu.label"),
    types: onToggleType
      ? cardTypes.map((value) => ({
          checked: activeTypes.includes(value),
          disabled: false,
          label: types(value),
          value,
        }))
      : [],
  };
};

const sortValues = [...CARD_LIST_SORTS, "revisit"] as const;

/** Does what a picked row says. */
export const pickView = (value: string, options: ViewMenuOptions): void => {
  if (isCardType(value)) {
    options.onToggleType?.(value);
  } else if (value === "clear") {
    options.onClearTypes?.();
  } else if (value === "save") {
    options.onSaveSearch?.();
  } else {
    const sort = sortValues.find((item) => item === value);
    if (sort) {
      options.onSortChange?.(sort);
    }
  }
};
