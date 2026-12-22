import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import type { CardType } from "@teak/shared/constants";
import { isCardOrderSort } from "@teak/shared/search/sort";
import { Effect } from "effect";
import { Suspense, useState } from "react";
import { Dices, SlidersHorizontal } from "vadivam";
import { Button } from "@/components/ui/button";
import { IconSvg } from "@/components/ui/IconSvg";
import { lazyWithPreload } from "@/lib/lazyWithPreload";
import type { LibrarySort } from "../../lib/searchUrlState";
import { cn } from "../../lib/utils";
import type { CardTypesTranslator } from "../cards/cardTypeLabel";

export interface ViewMenuProps {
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

const load = Effect.tryPromise(() => import("./ViewMenuControls"));
const Loaded = lazyWithPreload(Effect.map(load, (m) => m.ViewMenuControls));
const Shuffle = lazyWithPreload(Effect.map(load, (m) => m.ShuffleControl));

// Keep the initial header immediately interactive. The first activation
// opens the menu as soon as the Effect UI host is available.
export function ViewMenu(props: ViewMenuProps) {
  const { activeTypes, sort = "newest" } = props;
  const t = useTranslations("search");
  const types = useTranslations("cards.types");
  const [activated, setActivated] = useState(false);
  const count = activeTypes.length;
  const changedOrder = sort !== "newest" && sort !== "relevance";
  const changed = count > 0 || changedOrder;
  const label = viewMenuLabel(activeTypes, sort, t, types);
  const trigger = (
    <Button
      aria-expanded="false"
      aria-haspopup="menu"
      aria-label={label}
      className="text-muted-foreground hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground relative h-9 shrink-0 gap-1.5 px-2.5 font-normal max-lg:w-9 max-lg:px-0"
      onClick={() => setActivated(true)}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setActivated(true);
        }
      }}
      type="button"
      variant="ghost"
    >
      <IconSvg
        className={cn("size-4", changed && "text-primary")}
        icon={SlidersHorizontal}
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
  );
  return activated ? (
    <Suspense fallback={trigger}>
      <Loaded {...props} label={label} />
    </Suspense>
  ) : (
    trigger
  );
}

export function ReshuffleButton({ onReshuffle }: { onReshuffle: () => void }) {
  const t = useTranslations("search.viewMenu");
  return (
    <Suspense
      fallback={
        <Button
          aria-label={t("reshuffle")}
          className="text-muted-foreground hover:text-foreground size-9 shrink-0"
          onClick={onReshuffle}
          size="icon"
          type="button"
          variant="ghost"
        >
          <IconSvg className="size-4" icon={Dices} />
        </Button>
      }
    >
      <Shuffle onReshuffle={onReshuffle} />
    </Suspense>
  );
}
