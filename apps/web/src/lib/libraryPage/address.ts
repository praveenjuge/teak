import { CARD_PARAM } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  type AppSearch,
  appSearchParams,
  searchUrlStateOf,
  textParam,
  validateAppSearch,
  withSearchUrlState,
} from "@/lib/appSearch";
import { appRelativePath } from "@/lib/authUrls";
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
import { locationAtom, routerAtom } from "@/lib/routerAtom";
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
  /** The search in the URL now, ahead of a write still on its way. */
  const latestSearch = () =>
    validateAppSearch(
      router()?.latestLocation.search ?? registry.get(locationAtom).search
    );
  const goTo = (
    href: string,
    options: { replace?: boolean; resetScroll?: boolean } = {}
  ): Effect.Effect<void> =>
    Effect.suspend(() => {
      const now = router();
      const moved = now?.navigate({ href, ...options });
      return moved
        ? Effect.ignore(Effect.tryPromise(() => moved))
        : Effect.void;
    });
  const go = (...to: Parameters<typeof goTo>) => {
    Effect.runFork(goTo(...to));
  };

  const first = validateAppSearch(registry.get(locationAtom).search);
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
  const showCard = (cardId: string | null, replace: boolean) => {
    const href = cardHref(
      cardId,
      folderId ? folderPath(folderId) : LIBRARY_VIEW_PATHS[view],
      appSearchParams(latestSearch()).toString()
    );
    choose(cardId);
    go(href, { replace, resetScroll: false });
    return href;
  };
  /**
   * Goes Back to the list, only while the URL is still the card entry this
   * page pushed: any other write since (a search, a sort) means Back would
   * land elsewhere.
   */
  const backToList = () => {
    const entry = cardEntry;
    cardEntry = null;
    const { pathname, search } = window.location;
    if (entry === null || entry !== `${appRelativePath(pathname)}${search}`) {
      return false;
    }
    router()?.history.back();
    return true;
  };

  const readUrl = () => searchUrlStateOf(latestSearch());
  const writeUrl = (
    update: SearchUrlUpdate,
    options?: SearchUrlWriteOptions
  ) => {
    const now = router();
    // Once a move to another page has started, a late write (the search
    // box's pending words) would replace the URL under it and cancel it.
    if (!(now && isHere(now.latestLocation.pathname))) {
      return;
    }
    const current = readUrl();
    const next = update(current);
    if (isSameSearchUrlState(current, next)) {
      return;
    }
    const step = !options?.replace && isSearchUrlStep(current, next);
    const written = now.navigate({
      to: ".",
      search: (before: AppSearch) => withSearchUrlState(before, next),
      replace: !step,
      resetScroll: step,
    } as never);
    Effect.runFork(Effect.ignore(Effect.tryPromise(() => written)));
    // A click on a link applies the typed search just before it navigates;
    // written in the same tick, the router would fold this entry into the
    // link's push and the page left behind would lose its search.
    now.history.flush();
  };

  /** This page without what the URL asked for once. */
  const tidied = (search: string | URLSearchParams, ...names: string[]) =>
    goTo(
      libraryHref(
        appRelativePath(window.location.pathname),
        searchWithout(search.toString(), ...names)
      ),
      { replace: true, resetScroll: false }
    );

  const shared = readSharedText(appSearchParams(first));
  return {
    addCardsTo: (id: string) => go(addToFolderHref(id)),
    addedToFolder: (id: string, added: boolean) => {
      if (added) {
        go(folderPath(id));
      } else {
        Effect.runFork(tidied(window.location.search, ADD_TO_FOLDER_PARAM));
      }
    },
    /** `replace` is for a close that changes the search right after. */
    closeCard: ({ replace = false } = {}) => {
      if (registry.get(cardAtom) === null) {
        return;
      }
      if (!replace && backToList()) {
        choose(null);
        return;
      }
      cardEntry = null;
      showCard(null, true);
    },
    /** What another app shared as text, for a new note. */
    draft: shared ? sharedDraft(shared) : undefined,
    /** Takes the new-note request out of the URL. */
    focusedComposer: Effect.suspend(() =>
      tidied(withoutShareParams(window.location.search), FOCUS_COMPOSER_PARAM)
    ),
    focusComposerAtom: Atom.make(
      (get) => textParam(get(searchAtom), FOCUS_COMPOSER_PARAM) === "1"
    ),
    inputAtom: Atom.make(
      (get): LibraryInput => ({
        addToFolderId: folderId
          ? undefined
          : textParam(get(searchAtom), ADD_TO_FOLDER_PARAM),
        folderId,
        selectedCardId: get(cardAtom),
        url: get(searchStateAtom),
        view,
      })
    ),
    navigateView: (next: LibraryView) => {
      writeUrl((current) => ({ ...current, q: "" }), { replace: true });
      go(LIBRARY_VIEW_PATHS[next]);
    },
    openCard: (cardId: string) => {
      const next = cardId.trim();
      const open = registry.get(cardAtom);
      if (next && next !== open) {
        const entry = showCard(next, false);
        cardEntry = open === null ? entry : null;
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
    /** Shows another card in the open one's place. */
    switchCard: (cardId: string) => {
      const next = cardId.trim();
      if (next && next !== registry.get(cardAtom)) {
        const entry = showCard(next, true);
        cardEntry = cardEntry && entry;
      }
    },
    writeUrl,
  };
};
