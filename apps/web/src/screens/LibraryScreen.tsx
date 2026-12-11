import { Effect } from "effect";
import { useComposerRequests } from "@/components/forms";
import { SidebarToggle } from "@/components/sidebar";
import { useScoped } from "@/lib/scoped";
import { useCardQueryParamState } from "../hooks/useCardQueryParamState";
import { useLibraryUrl } from "../hooks/useLibraryUrl";
import type { LibraryView } from "../lib/libraryViews";
import { CardsReadBoundary } from "./CardsReadBoundary";
import { CardsScreen } from "./CardsScreen";

/** The library, a view of it or a folder, driven by its URL. */
export function LibraryScreen({
  folderId,
  view = "all",
}: {
  folderId?: string;
  view?: LibraryView;
}) {
  const url = useLibraryUrl({ folderId });
  const composer = useComposerRequests();
  const { composerDraft, focusComposer, onFocusComposerHandled } = url;
  useScoped(
    () =>
      Effect.sync(() => {
        if (composerDraft) {
          composer.addSharedText(composerDraft);
        }
      }),
    [composer, composerDraft]
  );
  useScoped(
    () =>
      Effect.sync(() => {
        if (focusComposer) {
          composer.requestFocus();
          onFocusComposerHandled();
        }
      }),
    [composer, focusComposer, onFocusComposerHandled]
  );
  const { selectedCardId, openCard, closeCard, switchCard } =
    useCardQueryParamState(url);
  const headerLeading = <SidebarToggle className="-ml-2" />;

  return (
    <CardsReadBoundary
      headerLeading={headerLeading}
      resetKey={JSON.stringify([
        folderId,
        view,
        url.addToFolderId,
        url.searchUrlState,
      ])}
    >
      {(retryKey) => (
        <CardsScreen
          addToFolderId={url.addToFolderId}
          folderId={folderId}
          headerLeading={headerLeading}
          onAddCardsToFolder={url.onAddCardsToFolder}
          onAddToFolderDone={url.onAddToFolderDone}
          onCloseCard={closeCard}
          onNavigateView={url.onNavigateView}
          onOpenCard={openCard}
          onOpenFolder={url.onOpenFolder}
          onSearchEverything={url.onSearchEverything}
          onSearchUrlStateChange={url.onSearchUrlStateChange}
          onSwitchCard={switchCard}
          queryRetryKey={retryKey}
          readSearchUrlState={url.readSearchUrlState}
          searchUrlState={url.searchUrlState}
          selectedCardId={selectedCardId}
          view={view}
        />
      )}
    </CardsReadBoundary>
  );
}
