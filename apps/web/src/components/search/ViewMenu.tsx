import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { type CardType, cardTypes } from "@teak/shared/constants";
import { CARD_ORDER_SORTS, isCardOrderSort } from "@teak/shared/search/sort";
import { Dices, FolderSearch, Layers, SlidersHorizontal } from "vadivam-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cardTypeIcon } from "../../lib/cardTypes";
import type { LibrarySort } from "../../lib/searchUrlState";
import { cn } from "../../lib/utils";
import type { CardTypesTranslator } from "../cards/cardTypeLabel";

interface ViewMenuProps {
  activeTypes: readonly CardType[];
  canSortByRelevance?: boolean;
  onClearTypes?: () => void;
  onSaveSearch?: () => void;
  onSortChange?: (sort: LibrarySort) => void;
  onToggleType?: (type: CardType) => void;
  revisit?: "empty" | "ready";
  sort?: LibrarySort;
}

export const viewMenuLabel = (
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

export function ViewMenu({
  activeTypes,
  canSortByRelevance = false,
  onClearTypes,
  onSaveSearch,
  onSortChange,
  onToggleType,
  revisit,
  sort = "newest",
}: ViewMenuProps) {
  const t = useTranslations("search");
  const types = useTranslations("cards.types");
  const count = activeTypes.length;
  const changedOrder = sort !== "newest" && sort !== "relevance";
  const changed = count > 0 || changedOrder;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={viewMenuLabel(activeTypes, sort, t, types)}
            className="text-muted-foreground hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground relative h-9 shrink-0 gap-1.5 px-2.5 font-normal max-lg:w-9 max-lg:px-0"
            type="button"
            variant="ghost"
          >
            <SlidersHorizontal
              className={cn("size-4", changed && "text-primary")}
            />
            <span aria-hidden="true" className="max-lg:hidden">
              {t("viewMenu.label")}
            </span>
            {count > 0 && (
              <span
                aria-hidden="true"
                className="bg-primary text-primary-foreground flex size-4 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums max-lg:absolute max-lg:top-1 max-lg:right-1 max-lg:size-3.5 max-lg:text-[9px]"
              >
                {count}
              </span>
            )}
            {count === 0 && changedOrder && (
              <span
                aria-hidden="true"
                className="bg-primary size-1.5 rounded-full max-lg:absolute max-lg:top-2 max-lg:right-2"
              />
            )}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-52">
        {onToggleType ? (
          <>
            <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
              {t("viewMenu.show")}
            </DropdownMenuLabel>
            {cardTypes.map((type) => {
              const Icon = cardTypeIcon(type);
              return (
                <DropdownMenuCheckboxItem
                  checked={activeTypes.includes(type)}
                  closeOnClick={false}
                  key={type}
                  onCheckedChange={() => onToggleType(type)}
                >
                  <Icon className="text-muted-foreground" />
                  {types(type)}
                </DropdownMenuCheckboxItem>
              );
            })}
            {count > 0 && onClearTypes && (
              <DropdownMenuItem
                className="text-muted-foreground"
                closeOnClick={false}
                onClick={onClearTypes}
              >
                {t("viewMenu.showAllTypes")}
              </DropdownMenuItem>
            )}
          </>
        ) : null}
        {onSortChange ? (
          <>
            {onToggleType ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
              {t("viewMenu.sort")}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              onValueChange={(value) => onSortChange(value as LibrarySort)}
              value={sort}
            >
              {canSortByRelevance ? (
                <DropdownMenuRadioItem value="relevance">
                  {t("viewMenu.sorts.relevance")}
                </DropdownMenuRadioItem>
              ) : null}
              <DropdownMenuRadioItem value="newest">
                {t("viewMenu.sorts.newest")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="oldest">
                {t("viewMenu.sorts.oldest")}
              </DropdownMenuRadioItem>
              {CARD_ORDER_SORTS.map((order) => (
                <DropdownMenuRadioItem key={order} value={order}>
                  {t(`viewMenu.sorts.${order}`)}
                </DropdownMenuRadioItem>
              ))}
              <DropdownMenuRadioItem value="shuffle">
                {t("viewMenu.sorts.shuffle")}
              </DropdownMenuRadioItem>
              {revisit ? (
                <DropdownMenuRadioItem
                  className="flex-wrap"
                  disabled={revisit === "empty"}
                  value="revisit"
                >
                  {t("viewMenu.sorts.revisit")}
                  <Layers className="text-muted-foreground ml-auto" />
                  {revisit === "empty" && (
                    <span className="text-muted-foreground w-full text-xs">
                      {t("viewMenu.nothingToRevisit")}
                    </span>
                  )}
                </DropdownMenuRadioItem>
              ) : null}
            </DropdownMenuRadioGroup>
          </>
        ) : null}
        {onSaveSearch ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onSaveSearch}>
              <FolderSearch />
              {t("viewMenu.saveAsSmartFolder")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ReshuffleButton({ onReshuffle }: { onReshuffle: () => void }) {
  const t = useTranslations("search.viewMenu");
  return (
    <TooltipProvider delay={300}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label={t("reshuffle")}
              className="text-muted-foreground hover:text-foreground size-9 shrink-0"
              onClick={onReshuffle}
              size="icon"
              type="button"
              variant="ghost"
            >
              <Dices className="size-4" />
            </Button>
          }
        />
        <TooltipContent>{t("reshuffle")}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
