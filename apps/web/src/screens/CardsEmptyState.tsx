import type { Messages } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import type { ReactNode } from "react";
import {
  Archive,
  Folder,
  FolderSearch,
  FolderX,
  Heart,
  Pencil,
  Plus,
  Trash,
  type VadivamIcon,
} from "vadivam-react";
import { CardsGridSkeleton } from "@/components/feedback/CardSkeleton";
import { AddCardEmptyState } from "@/components/forms";
import {
  NoSearchResults,
  type NoSearchResultsProps,
} from "@/components/search/NoSearchResults";
import { Button } from "@/components/ui/button";
import type { SemanticSearchOutcome } from "../hooks/useSemanticSearch";
import type { FolderSummary } from "../lib/folders";
import type { LibraryView } from "../lib/libraryViews";

type CardsScreenMessage = keyof Messages["screens"]["cards"];

const EMPTY_VIEW_COPY: Record<
  Exclude<LibraryView, "all">,
  { icon: VadivamIcon; text: CardsScreenMessage }
> = {
  favorites: {
    icon: Heart,
    text: "emptyFavorites",
  },
  archive: {
    icon: Archive,
    text: "emptyArchive",
  },
  trash: { icon: Trash, text: "emptyTrash" },
};

interface CardsEmptyStateProps {
  folder: FolderSummary | null | undefined;
  hasNoFilters: boolean;
  hasNoSearchFilters: boolean;
  hiddenCardsHint: ReactNode;
  isFolderView: boolean;
  /** The cards, or the answer that decides there are none, still load. */
  isLoading: boolean;
  listsTodo: boolean;
  noResults: NoSearchResultsProps;
  onAddCardsToFolder: (folderId: string) => void;
  onEditSmartFolder: () => void;
  onGoToEverything: () => void;
  onOpenCard: (cardId: string) => void;
  showArchivedOnly: boolean;
  /** A `like:` or mood search, and how its search by meaning went. */
  similar: {
    anchorPending: boolean;
    like: boolean;
    outcome: SemanticSearchOutcome | null;
    retry: () => void;
  } | null;
  vaultLoading: boolean;
  view?: LibraryView;
}

/** What the library shows where its cards would be when it has none. */
export function CardsEmptyState({
  folder,
  hasNoFilters,
  hasNoSearchFilters,
  hiddenCardsHint,
  isFolderView,
  isLoading,
  listsTodo,
  noResults,
  onAddCardsToFolder,
  onEditSmartFolder,
  onGoToEverything,
  onOpenCard,
  showArchivedOnly,
  similar,
  vaultLoading,
  view,
}: CardsEmptyStateProps) {
  const t = useTranslations("screens.cards");
  const tc = useTranslations("common");

  if (isFolderView && folder === null) {
    return (
      <div className="flex flex-col items-center gap-3 py-24 text-center">
        <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
          <FolderX aria-hidden="true" className="size-4" />
        </span>
        <p className="text-muted-foreground text-sm">
          {t("folderMayBeDeleted")}
        </p>
        <Button onClick={onGoToEverything} variant="outline">
          {t("goToEverything")}
        </Button>
      </div>
    );
  }

  if (isLoading) {
    return <CardsGridSkeleton />;
  }

  if (folder?.kind === "smart" && hasNoSearchFilters) {
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-3 py-24 text-center">
        <span className="bg-muted flex size-10 items-center justify-center rounded-full">
          <FolderSearch aria-hidden="true" className="size-4" />
        </span>
        <p>{listsTodo ? t("nothingLeftToDo") : t("noSmartFolderMatches")}</p>
        <Button onClick={onEditSmartFolder} variant="outline">
          <Pencil />
          {t("editSearch")}
        </Button>
      </div>
    );
  }

  if (folder && hasNoSearchFilters) {
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-3 py-24 text-center">
        <span className="bg-muted flex size-10 items-center justify-center rounded-full">
          <Folder aria-hidden="true" className="size-4" />
        </span>
        <p>{t("noCardsInFolder")}</p>
        {hiddenCardsHint}
        <Button onClick={() => onAddCardsToFolder(folder.id)} variant="outline">
          <Plus />
          {t("addCards")}
        </Button>
      </div>
    );
  }

  let emptyView: Exclude<LibraryView, "all"> | null = null;
  if (view && view !== "all") {
    emptyView = view;
  } else if (showArchivedOnly) {
    emptyView = "archive";
  }
  if (emptyView && hasNoSearchFilters) {
    const { icon: Icon, text } = EMPTY_VIEW_COPY[emptyView];
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-3 py-24 text-center">
        <span className="bg-muted flex size-10 items-center justify-center rounded-full">
          <Icon aria-hidden="true" className="size-4" />
        </span>
        <p>{t(text)}</p>
        {hiddenCardsHint}
      </div>
    );
  }

  if (hasNoFilters) {
    if (vaultLoading) {
      return <CardsGridSkeleton />;
    }
    return (
      <>
        <AddCardEmptyState onOpenCard={onOpenCard} />
        {hiddenCardsHint ? (
          <div className="mt-4 text-center">{hiddenCardsHint}</div>
        ) : null}
      </>
    );
  }

  if (similar) {
    let message = similar.like ? t("nothingSimilar") : t("noMoodMatches");
    let canRetry = false;
    if (similar.outcome === "pending" || similar.anchorPending) {
      message = t("stillLearning");
      canRetry = true;
    } else if (similar.outcome === "rate_limited") {
      message = t("tooManySearches");
    } else if (similar.outcome === "unavailable") {
      message = t("semanticUnavailable");
      canRetry = true;
    }
    return (
      <div className="space-y-3 py-12 text-center">
        <p className="text-muted-foreground">{message}</p>
        {canRetry && (
          <Button onClick={similar.retry} variant="ghost">
            {tc("tryAgain")}
          </Button>
        )}
      </div>
    );
  }

  return <NoSearchResults {...noResults} />;
}
