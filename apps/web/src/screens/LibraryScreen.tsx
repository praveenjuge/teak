import { Effect } from "effect";
import { useComposerRequests } from "@/components/forms";
import { SidebarToggle } from "@/components/sidebar";
import { useScoped } from "@/lib/scoped";
import { useCardQueryParamState } from "../hooks/useCardQueryParamState";
import { useLibraryUrl } from "../hooks/useLibraryUrl";
import type { LibraryView } from "../lib/libraryViews";
import { CardsScreen } from "./CardsScreen";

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
  // Clearing the one-shot URL can remount the composer. Focus the
  // destination after that navigation has committed.
  useScoped(
    () =>
      focusComposer
        ? Effect.promise(onFocusComposerHandled).pipe(
            Effect.andThen(Effect.sync(composer.requestFocus))
          )
        : Effect.void,
    [composer, focusComposer, onFocusComposerHandled]
  );
  const { selectedCardId, openCard, closeCard, switchCard } =
    useCardQueryParamState(url);

  return (
    <CardsScreen
      addToFolderId={url.addToFolderId}
      folderId={folderId}
      headerLeading={<SidebarToggle className="-ml-2" />}
      onAddCardsToFolder={url.onAddCardsToFolder}
      onAddToFolderDone={url.onAddToFolderDone}
      onCloseCard={closeCard}
      onNavigateView={url.onNavigateView}
      onOpenCard={openCard}
      onOpenFolder={url.onOpenFolder}
      onSearchEverything={url.onSearchEverything}
      onSearchUrlStateChange={url.onSearchUrlStateChange}
      onSwitchCard={switchCard}
      readSearchUrlState={url.readSearchUrlState}
      searchUrlState={url.searchUrlState}
      selectedCardId={selectedCardId}
      view={view}
    />
  );
}
