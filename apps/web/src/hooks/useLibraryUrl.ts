import {
  useLocation,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { CARD_PARAM } from "@teak/shared/webRoutes";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  type AppSearch,
  appSearchParams,
  searchUrlStateOf,
  textParam,
  validateAppSearch,
  withSearchUrlState,
} from "@/lib/appSearch";
import { folderPath } from "@/lib/folders";
import {
  ADD_TO_FOLDER_PARAM,
  addToFolderHref,
  cardHref,
  libraryHref,
  searchWithout,
} from "@/lib/libraryUrl";
import {
  FOCUS_COMPOSER_PARAM,
  LIBRARY_VIEW_PATHS,
  type LibraryView,
} from "@/lib/libraryViews";
import {
  isSameSearchUrlState,
  isSearchUrlStep,
  serializeSearchUrlState,
} from "@/lib/searchUrlState";
import {
  readSharedText,
  SHARE_FILES_PARAM,
  sharedDraft,
  withoutShareParams,
} from "@/lib/share/sharedContent";
import type {
  SearchUrlUpdate,
  SearchUrlWriteOptions,
} from "./useCardsSearchController";
import { useSharedFiles } from "./useSharedFiles";

/**
 * Everything the library reads from its URL and writes back to it: the open
 * card, the search, the folder being added to and a new-note request. The
 * URL is the search's only record: the page shows what it says, and every
 * change to the search is a navigation.
 */
export function useLibraryUrl({ folderId }: { folderId?: string } = {}) {
  const router = useRouter();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const search: AppSearch = useSearch({ from: "/_app" });
  const cardIdFromUrl = textParam(search, CARD_PARAM) ?? null;
  const addToFolderId = folderId
    ? undefined
    : textParam(search, ADD_TO_FOLDER_PARAM);
  const focusComposer = textParam(search, FOCUS_COMPOSER_PARAM) === "1";
  const [composerDraft] = useState(() => {
    const shared = readSharedText(appSearchParams(search));
    return shared ? sharedDraft(shared) : undefined;
  });
  useSharedFiles(textParam(search, SHARE_FILES_PARAM) ?? null);
  // Only the search's own params, so opening a card keeps the same state.
  const searchKey = serializeSearchUrlState(searchUrlStateOf(search));
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key names the search
  const searchUrlState = useMemo(() => searchUrlStateOf(search), [searchKey]);

  // The search in the URL now, ahead of the render while a write is on its
  // way: writes build on it, so two quick ones never undo each other.
  const readSearchUrlState = useCallback(
    () => searchUrlStateOf(validateAppSearch(router.latestLocation.search)),
    [router]
  );

  // The page this search belongs to. Once a move to another page has
  // started, a late write (the search box's pending words) would replace the
  // URL under the move and cancel it.
  const pagePathRef = useRef(pathname);
  const onSearchUrlStateChange = useCallback(
    (update: SearchUrlUpdate, options?: SearchUrlWriteOptions) => {
      if (router.latestLocation.pathname !== pagePathRef.current) {
        return;
      }
      const current = readSearchUrlState();
      const next = update(current);
      if (isSameSearchUrlState(current, next)) {
        return;
      }
      // A new sort, type, tag or filter is a step Back returns from, and
      // starts at the top; typing only replaces the entry.
      const step = !options?.replace && isSearchUrlStep(current, next);
      navigate({
        to: ".",
        search: (prev: AppSearch) => withSearchUrlState(prev, next),
        replace: !step,
        resetScroll: step,
      } as never);
      // A click on a link applies the typed search just before it navigates;
      // written in the same tick, the router would fold this entry into the
      // link's push and the page left behind would lose its search.
      router.history.flush();
    },
    [navigate, readSearchUrlState, router]
  );

  const onNavigateView = useCallback(
    (nextView: LibraryView) => {
      // The search text belongs to the page being left; its filters stay.
      onSearchUrlStateChange((current) => ({ ...current, q: "" }), {
        replace: true,
      });
      navigate({ href: LIBRARY_VIEW_PATHS[nextView] });
    },
    [navigate, onSearchUrlStateChange]
  );

  // The same search in the whole library, from a view that found nothing.
  // This page's entry keeps its search, so Back returns to it.
  const onSearchEverything = useCallback(() => {
    const query = serializeSearchUrlState(readSearchUrlState());
    navigate({
      href: libraryHref(LIBRARY_VIEW_PATHS.all, new URLSearchParams(query)),
    });
  }, [navigate, readSearchUrlState]);

  const cardEntryUrlRef = useRef<string | null>(null);

  const setCardId = (cardId: string | null, replace: boolean) => {
    const nextUrl = cardHref(
      cardId,
      pathname,
      appSearchParams(router.latestLocation.search as AppSearch).toString()
    );
    cardEntryUrlRef.current = cardId ? nextUrl : null;
    navigate({ href: nextUrl, replace, resetScroll: false });
  };

  // Back only while the URL is still the card entry this page pushed: any
  // other write since (a search, a sort) means Back would land elsewhere.
  const popCardEntry = () => {
    const entryUrl = cardEntryUrlRef.current;
    cardEntryUrlRef.current = null;
    if (
      entryUrl === null ||
      entryUrl !== `${window.location.pathname}${window.location.search}`
    ) {
      return false;
    }
    router.history.back();
    return true;
  };

  const onAddToFolderDone = useCallback(
    (targetFolderId: string, added: boolean) => {
      if (added) {
        navigate({ href: folderPath(targetFolderId) });
        return;
      }
      navigate({
        href: libraryHref(
          window.location.pathname,
          searchWithout(window.location.search, ADD_TO_FOLDER_PARAM)
        ),
        replace: true,
        resetScroll: false,
      });
    },
    [navigate]
  );

  const onFocusComposerHandled = useCallback(() => {
    navigate({
      href: libraryHref(
        window.location.pathname,
        searchWithout(
          withoutShareParams(window.location.search),
          FOCUS_COMPOSER_PARAM
        )
      ),
      replace: true,
      resetScroll: false,
    });
  }, [navigate]);

  return {
    addToFolderId,
    cardIdFromUrl,
    composerDraft,
    focusComposer,
    onAddCardsToFolder: useCallback(
      (targetFolderId: string) =>
        navigate({ href: addToFolderHref(targetFolderId) }),
      [navigate]
    ),
    onAddToFolderDone,
    onFocusComposerHandled,
    onNavigateView,
    onOpenFolder: useCallback(
      (targetFolderId: string) =>
        navigate({ href: folderPath(targetFolderId) }),
      [navigate]
    ),
    onSearchEverything,
    onSearchUrlStateChange,
    popCardEntry,
    readSearchUrlState,
    pushCardId: (cardId: string) => setCardId(cardId, false),
    replaceCardId: (cardId: string | null) => setCardId(cardId, true),
    searchUrlState,
  };
}
