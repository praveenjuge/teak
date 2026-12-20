import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import {
  Archive,
  Folder,
  FolderSearch,
  FolderX,
  Heart,
  Pencil,
  Plus,
  Trash,
} from "vadivam";
import { CardsGridSkeleton } from "@/components/feedback/CardSkeleton";
import { AddCardEmptyState } from "@/components/forms";
import {
  NoSearchResults,
  type NoSearchResultsProps,
} from "@/components/search/NoSearchResults";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { SemanticSearchOutcome } from "../hooks/useSemanticSearch";
import type { FolderSummary } from "../lib/folders";
import type { LibraryView } from "../lib/libraryViews";

const emptyViewCopy = {
  favorites: "emptyFavorites",
  archive: "emptyArchive",
  trash: "emptyTrash",
} as const;

const icons = {
  favorites: Heart,
  archive: Archive,
  trash: Trash,
  missing: FolderX,
  smart: FolderSearch,
  manual: Folder,
};
const Activated = Schema.TaggedStruct("Activated", {});
const Notice = Html.component({
  name: "EmptyLibraryNotice",
  props: Schema.Struct({
    kind: Schema.Literals([
      "favorites",
      "archive",
      "trash",
      "missing",
      "manual",
      "smart",
      "similar",
    ]),
    message: Schema.String,
    hint: Schema.NullOr(Schema.String),
    action: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({}),
  message: Activated,
  events: Activated,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { kind, message, hint, action } = h.props;
    const similar = kind === "similar";
    const missing = kind === "missing";
    const button = h.button
      .attrs({ "data-slot": "button", type: "button" })
      .class(buttonVariants({ variant: similar ? "ghost" : "outline" }))
      .on("click", Activated.make({}));
    if (similar) {
      return h.div
        .class("space-y-3 py-12 text-center")
        .children(
          h.p.class("text-muted-foreground").children(message),
          action && button.children(action)
        );
    }
    return h.div
      .class(
        "flex flex-col items-center gap-3 py-24 text-center",
        !missing && "text-muted-foreground"
      )
      .children(
        h.span
          .class(
            "bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full"
          )
          .children(Icon(h, icons[kind], { class: "size-4" })),
        h.p.class(missing && "text-muted-foreground text-sm").children(message),
        hint && h.p.class("text-muted-foreground text-xs").children(hint),
        action &&
          button.children(
            kind === "manual" && Icon(h, Plus),
            kind === "smart" && Icon(h, Pencil),
            action
          )
      );
  },
});
interface CardsEmptyStateProps {
  folder: FolderSummary | null | undefined;
  hasNoFilters: boolean;
  hasNoSearchFilters: boolean;
  isFolderView: boolean;
  isLoading: boolean;
  listsTodo: boolean;
  noResults: NoSearchResultsProps;
  onAddCardsToFolder: (folderId: string) => void;
  onEditSmartFolder: () => void;
  onGoToEverything: () => void;
  onOpenCard: (cardId: string) => void;
  showArchivedOnly: boolean;
  similar: {
    anchorPending: boolean;
    like: boolean;
    outcome: SemanticSearchOutcome | null;
    retry: () => void;
  } | null;
  vaultLoading: boolean;
  view?: LibraryView;
  viewHasHiddenCards: boolean;
}

/** What the library shows where its cards would be when it has none. */
export function CardsEmptyState({
  folder,
  hasNoFilters,
  hasNoSearchFilters,
  viewHasHiddenCards,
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

  const hint = viewHasHiddenCards ? t("hiddenCardsHint") : null;
  if (isFolderView && folder === null) {
    return (
      <EffectView
        component={Notice}
        onEmit={onGoToEverything}
        props={{
          kind: "missing",
          message: t("folderMayBeDeleted"),
          hint: null,
          action: t("goToEverything"),
        }}
      />
    );
  }
  if (isLoading) {
    return <CardsGridSkeleton />;
  }
  if (folder?.kind === "smart" && hasNoSearchFilters) {
    return (
      <EffectView
        component={Notice}
        onEmit={onEditSmartFolder}
        props={{
          kind: "smart",
          message: listsTodo ? t("nothingLeftToDo") : t("noSmartFolderMatches"),
          hint: null,
          action: t("editSearch"),
        }}
      />
    );
  }
  if (folder && hasNoSearchFilters) {
    return (
      <EffectView
        component={Notice}
        onEmit={() => onAddCardsToFolder(folder.id)}
        props={{
          kind: "manual",
          message: t("noCardsInFolder"),
          hint,
          action: t("addCards"),
        }}
      />
    );
  }
  let emptyView: Exclude<LibraryView, "all"> | null = null;
  if (view && view !== "all") {
    emptyView = view;
  } else if (showArchivedOnly) {
    emptyView = "archive";
  }
  if (emptyView && hasNoSearchFilters) {
    return (
      <EffectView
        component={Notice}
        props={{
          kind: emptyView,
          message: t(emptyViewCopy[emptyView]),
          hint,
          action: null,
        }}
      />
    );
  }

  if (hasNoFilters) {
    if (vaultLoading) {
      return <CardsGridSkeleton />;
    }
    return (
      <>
        <AddCardEmptyState onOpenCard={onOpenCard} />
        {hint ? (
          <p className="text-muted-foreground mt-4 text-center text-xs">
            {hint}
          </p>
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
      <EffectView
        component={Notice}
        onEmit={canRetry ? similar.retry : undefined}
        props={{
          kind: "similar",
          message,
          hint: null,
          action: canRetry ? tc("tryAgain") : null,
        }}
      />
    );
  }

  return <NoSearchResults {...noResults} />;
}
