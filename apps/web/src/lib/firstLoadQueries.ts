import type { QueryKey } from "@tanstack/react-query";
import type { Id } from "@teak/shared/model";
import { TAGS_PATH } from "@teak/shared/webRoutes";
import { initialCardsSearchQueryArgs } from "./cardsSearchState";
import { type FolderSummary, folderIdForPath } from "./folders";
import { ADD_TO_FOLDER_PARAM } from "./libraryUrl";
import { libraryViewForPath } from "./libraryViews";
import { gridCardsQueryArgs, showsPinnedStrip } from "./pinnedCards";
import { accountQueries } from "./queries/account";
import { cardQueries } from "./queries/cards";
import { dataQueries } from "./queries/data";
import { folderQueries } from "./queries/folders";
import { tagQueries } from "./queries/tags";
import { parseSearchUrlState } from "./searchUrlState";
import {
  settingsDataForPath,
  settingsSectionForPath,
} from "./settingsSections";

/**
 * The queries a page shows first, as the factories in `lib/queries/` build
 * them: the server runs them for a page load's first paint
 * (`firstLoadSeeds.ts`), and the browser prefetches them as someone heads
 * for a link (`routePrefetch.ts`).
 */
export interface FirstLoadQuery {
  /** Set on a paginated read, whose first page is what's read. */
  initialPageParam?: unknown;
  queryKey: QueryKey;
}

export interface FirstLoadContext {
  folders?: readonly Pick<FolderSummary, "_id" | "kind">[];
}

/** Whether a first query reads pages, so it's prefetched as one. */
export const readsPages = (query: FirstLoadQuery): boolean =>
  "initialPageParam" in query;

export function firstLoadQueries(
  url: Pick<URL, "pathname" | "searchParams">,
  { folders }: FirstLoadContext = {}
): FirstLoadQuery[] {
  const queries: FirstLoadQuery[] = [
    accountQueries.authUser(),
    accountQueries.cardCreation(),
    folderQueries.list(),
  ];
  if (url.pathname === TAGS_PATH) {
    queries.push(tagQueries.summary());
    return queries;
  }
  if (settingsSectionForPath(url.pathname)) {
    // Only what the page shows, as SettingsProvider loads it.
    const data = settingsDataForPath(url.pathname);
    queries.push(accountQueries.currentUser());
    if (data.apiKeys) {
      queries.push(accountQueries.apiKeys());
    }
    if (data.inboundEmail) {
      queries.push(accountQueries.inboundEmail());
    }
    if (data.exportState) {
      queries.push(dataQueries.latestExport());
    }
    if (data.importState) {
      queries.push(dataQueries.latestImport());
    }
    return queries;
  }
  const folderId = folderIdForPath(url.pathname);
  const view = folderId ? "all" : libraryViewForPath(url.pathname);
  if (!view) {
    return queries;
  }
  queries.push(cardQueries.vaultSetup());
  if (folderId) {
    queries.push(folderQueries.folder({ folderId: folderId as Id<"folders"> }));
  }
  const manualFolder =
    folderId !== null &&
    folders?.some(({ _id, kind }) => _id === folderId && kind !== "smart");
  const cardsArgs =
    folderId && !manualFolder
      ? null
      : initialCardsSearchQueryArgs(
          view,
          parseSearchUrlState(url.searchParams)
        );
  if (cardsArgs) {
    // The plain library shows its pinned cards in a row above the grid, and
    // the grid's own query leaves them out.
    const pinnedStrip = showsPinnedStrip({
      isAddingToFolder: Boolean(url.searchParams.get(ADD_TO_FOLDER_PARAM)),
      isFolderView: folderId !== null,
      queryArgs: cardsArgs,
      view,
    });
    if (pinnedStrip) {
      queries.push(cardQueries.pinned());
    }
    queries.push(
      cardQueries.search({
        ...gridCardsQueryArgs(cardsArgs, pinnedStrip),
        ...(folderId ? { folderId: folderId as Id<"folders"> } : {}),
      })
    );
  }
  return queries;
}
