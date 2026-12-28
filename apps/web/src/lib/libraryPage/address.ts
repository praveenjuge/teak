import { CARD_PARAM } from "@teak/shared/web/webRoutes";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  type AppSearch,
  appSearchParams,
  searchUrlStateOf,
  textParam,
  validateAppSearch,
} from "@/lib/appSearch";
import type { SearchUrlUpdate, SearchUrlWriteOptions } from "@/lib/cardsSearch";
import { folderIdForPath, folderPath } from "@/lib/folders";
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
  libraryViewForPath,
} from "@/lib/libraryViews";
import {
  goTo,
  locationAtom,
  locationNow,
  openerIn,
  routerAtom,
} from "@/lib/routerAtom";
import { fire } from "@/lib/scoped";
import {
  isSameSearchUrlState,
  isSearchUrlStep,
  SEARCH_URL_PARAMS,
  serializeSearchUrlState,
} from "@/lib/searchUrlState";
import {
  readSharedText,
  SHARE_FILES_PARAM,
  sharedDraft,
  withoutShareParams,
} from "@/lib/share/sharedContent";
import { makeCardScroll } from "./cardScroll";
import type { LibraryInput } from "./index";

/** The library page an address belongs to: a view, or one folder. */
export interface LibraryPlace {
  readonly folderId?: string;
  readonly view: LibraryView;
}

const cardIn = (search: AppSearch) =>
  textParam(search, CARD_PARAM)?.trim() || null;

/**
 * A library page's address: what it says to show, and the ways the page
 * changes it. The open card shows at once, ahead of the router.
 */
export const makeLibraryAddress = (
  registry: AtomRegistry.AtomRegistry,
  { folderId, view }: LibraryPlace
) => {
  const isHere = (pathname: string) =>
    folderId
      ? folderIdForPath(pathname) === folderId
      : libraryViewForPath(pathname) === view;
  const router = () => registry.get(routerAtom);
  /** The search in the URL now. */
  const latestSearch = () => validateAppSearch(locationNow(registry).search);
  const here = <A, E>(effect: Effect.Effect<A, E, AtomRegistry.AtomRegistry>) =>
    Effect.provideService(effect, AtomRegistry.AtomRegistry, registry);
  const go = openerIn(registry);

  const first = latestSearch();
  /** This page's search; a move to another page leaves it as it was. */
  const searchAtom = Atom.readable((get): AppSearch => {
    const { pathname, search } = get(locationAtom);
    const before = get.self<AppSearch>();
    return isHere(pathname) || before._tag === "None"
      ? validateAppSearch(search)
      : before.value;
  });
  // As text, so a card that opens or closes keeps the same search.
  const searchKeyAtom = Atom.make((get) =>
    serializeSearchUrlState(searchUrlStateOf(get(searchAtom)))
  );
  const searchStateAtom = Atom.make((get) => {
    get(searchKeyAtom);
    return searchUrlStateOf(get.once(searchAtom));
  });

  /** The card in the URL, numbered by each change of it. */
  const urlCardAtom = Atom.readable(
    (get): { readonly cardId: string | null; readonly change: number } => {
      const cardId = cardIn(get(searchAtom));
      const before = get.self<{ cardId: string | null; change: number }>();
      if (before._tag === "None") {
        return { cardId, change: 0 };
      }
      return before.value.cardId === cardId
        ? before.value
        : { cardId, change: before.value.change + 1 };
    }
  );
  /** The card the page opened or closed, until the URL's next change. */
  const chosenAtom = Atom.make<{
    readonly cardId: string | null;
    readonly since: number;
  } | null>(null).pipe(Atom.keepAlive);
  const cardAtom = Atom.make((get) => {
    const { cardId, change } = get(urlCardAtom);
    const chosen = get(chosenAtom);
    return chosen?.since === change ? chosen.cardId : cardId;
  });
  const choose = (cardId: string | null) =>
    registry.set(chosenAtom, {
      cardId,
      since: registry.get(urlCardAtom).change,
    });

  // The history entry this page pushed for a card, with the list behind it.
  let cardEntry: string | null = null;
  const cardScroll = makeCardScroll();
  const showCard = (cardId: string | null, replace: boolean) => {
    choose(cardId);
    go(
      cardHref(
        cardId,
        folderId ? folderPath(folderId) : LIBRARY_VIEW_PATHS[view],
        appSearchParams(latestSearch()).toString()
      ),
      { replace, resetScroll: false }
    );
    return router()?.location().url ?? null;
  };
  /** Shows another card in the open one's place. */
  const switchCard = (cardId: string) => {
    const next = cardId.trim();
    if (next && next !== registry.get(cardAtom)) {
      const entry = showCard(next, true);
      cardEntry = cardEntry && entry;
    }
  };
  /**
   * Goes Back to the list, only while the URL is still the card entry this
   * page pushed: any other write since (a search, a sort) means Back would
   * land elsewhere.
   */
  const backToList = () => {
    const entry = cardEntry;
    cardEntry = null;
    const now = router();
    if (entry === null || entry !== now?.location().url) {
      return false;
    }
    cardScroll.closing();
    fire(now.back);
    return true;
  };

  const readUrl = () => searchUrlStateOf(latestSearch());
  const writeUrl = (
    update: SearchUrlUpdate,
    options?: SearchUrlWriteOptions
  ) => {
    const now = router();
    // The search box's pending words can settle after a move to another page,
    // which they aren't about.
    if (!(now && isHere(locationNow(registry).pathname))) {
      return;
    }
    const current = readUrl();
    const next = update(current);
    if (isSameSearchUrlState(current, next)) {
      return;
    }
    const step = !options?.replace && isSearchUrlStep(current, next);
    const params = new URLSearchParams(serializeSearchUrlState(next));
    fire(
      now.patchSearch(
        now.location().route,
        Object.fromEntries(
          SEARCH_URL_PARAMS.map((name) => [name, params.get(name) ?? undefined])
        ),
        { history: step ? "push" : "replace", scroll: step }
      )
    );
  };

  /** This page without what the URL asked for once. */
  const tidied = (without: (search: string) => URLSearchParams) =>
    Effect.suspend(() => {
      const { pathname } = locationNow(registry);
      const search = appSearchParams(latestSearch()).toString();
      return here(
        goTo(libraryHref(pathname, without(search)), {
          replace: true,
          resetScroll: false,
        })
      );
    });

  const shared = readSharedText(appSearchParams(first));
  return {
    addCardsTo: (id: string) => go(addToFolderHref(id)),
    addedToFolder: (id: string, added: boolean) => {
      if (added) {
        go(folderPath(id));
      } else {
        fire(tidied((search) => searchWithout(search, ADD_TO_FOLDER_PARAM)));
      }
    },
    /**
     * Closes the open card, if there is one. `replace` is for a close that
     * changes the search right after.
     */
    closeCard: ({ replace = false } = {}): boolean => {
      if (registry.get(cardAtom) === null) {
        return false;
      }
      if (!replace && backToList()) {
        choose(null);
        return true;
      }
      cardEntry = null;
      showCard(null, true);
      return true;
    },
    /** What another app shared as text, for a new note. */
    draft: shared ? sharedDraft(shared) : undefined,
    /** Takes the new-note request out of the URL. */
    focusedComposer: tidied((search) =>
      searchWithout(withoutShareParams(search).toString(), FOCUS_COMPOSER_PARAM)
    ),
    focusComposerAtom: Atom.make(
      (get) => textParam(get(searchAtom), FOCUS_COMPOSER_PARAM) === "1"
    ),
    inputAtom: Atom.make((get): LibraryInput => ({
      addToFolderId: folderId
        ? undefined
        : textParam(get(searchAtom), ADD_TO_FOLDER_PARAM),
      folderId,
      selectedCardId: get(cardAtom),
      url: get(searchStateAtom),
      view,
    })),
    navigateView: (next: LibraryView) => {
      writeUrl((current) => ({ ...current, q: "" }), { replace: true });
      go(LIBRARY_VIEW_PATHS[next]);
    },
    /** Opens a card, or shows it in the open one's place. */
    openCard: (cardId: string) => {
      if (registry.get(cardAtom) !== null) {
        switchCard(cardId);
      } else if (cardId.trim()) {
        cardScroll.opened();
        cardEntry = showCard(cardId.trim(), false);
      }
    },
    openFolder: (id: string) => go(folderPath(id)),
    readUrl,
    searchEverything: () =>
      go(
        libraryHref(
          LIBRARY_VIEW_PATHS.all,
          new URLSearchParams(serializeSearchUrlState(readUrl()))
        )
      ),
    /** The files another app shared, by the share's id. */
    sharedFilesAtom: Atom.make(
      (get) => textParam(get(searchAtom), SHARE_FILES_PARAM) ?? null
    ),
    switchCard,
    writeUrl,
  };
};
