import type { Id } from "@teak/api/appApi/model";
import { TAGS_PATH } from "@teak/shared/webRoutes";
import type { QueryKey } from "@/lib/appStore";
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
 * them. Each signed-in page's loader starts them (`pageQueries.ts`): on the
 * server for a page load's first paint, in the browser as someone heads for
 * a link.
 */
export interface FirstLoadQuery {
  /** Set on a paginated read, whose first page is what's read. */
  initialPageParam?: unknown;
  queryKey: QueryKey;
}

export interface FirstLoadContext {
  folders?: readonly Pick<FolderSummary, "id" | "kind">[];
  server?: boolean;
}

/** Whether a first query reads pages, so it's prefetched as one. */
export const readsPages = (query: FirstLoadQuery): boolean =>
  "initialPageParam" in query;

export function firstLoadQueries(
  url: Pick<URL, "pathname" | "searchParams">,
  { folders, server }: FirstLoadContext = {}
): FirstLoadQuery[] {
  const libraryView = libraryViewForPath(url.pathname);
  const folderId = folderIdForPath(url.pathname);
  const renderLibrary = server && (libraryView !== null || folderId !== null);
  const queries: FirstLoadQuery[] = [accountQueries.me()];
  // A library view can paint its grid before the sidebar has its folders.
  if (!renderLibrary) {
    queries.push(folderQueries.list());
  }
  if (url.pathname === TAGS_PATH) {
    queries.push(tagQueries.summary());
    return queries;
  }
  if (settingsSectionForPath(url.pathname)) {
    // Only what the page shows, as SettingsProvider loads it.
    const data = settingsDataForPath(url.pathname);
    if (data.apiKeys) {
      queries.push(accountQueries.apiKeys());
    }
    if (data.inboundEmail) {
      queries.push(accountQueries.emailSaving());
    }
    if (data.exportState) {
      queries.push(dataQueries.latestExport());
    }
    if (data.importState) {
      queries.push(dataQueries.latestImport());
    }
    return queries;
  }
  const view = folderId ? "all" : libraryView;
  if (!view) {
    return queries;
  }
  if (folderId) {
    queries.push(folderQueries.folder({ folderId }));
  }
  // A cold folder URL needs only its ID. The backend applies the stored
  // rule for an unknown smart folder. Known smart folders use the screen's
  // rule-specific cache key and skip this speculative read.
  const knownSmart =
    folderId &&
    folders?.some(({ id, kind }) => id === folderId && kind === "smart");
  const cardsArgs = knownSmart
    ? null
    : initialCardsSearchQueryArgs(view, parseSearchUrlState(url.searchParams));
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
