import { Context, Effect, Option, Schedule, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { cardElement } from "@/components/cards/cardElement";
import { isOptimisticCard } from "@/components/cards/types";
import { addSharedText, openNewNote } from "@/components/forms/composerState";
import { savePasted } from "@/components/forms/saveNote";
import { gridTabStop, makeGridFocus } from "@/components/grids/gridFocus";
import { focusRevisitDeck } from "@/components/revisit/focusRevisitDeck";
import { type AppStore, appStoreAtom } from "@/lib/appStore/store";
import { type AppServices, StoreService } from "@/lib/appStore/ui";
import { isOverlayOpen, isTypingTarget } from "@/lib/keyboardShortcuts";
import {
  focusedElement,
  focusOnceLost,
  giveFocusBack,
} from "@/lib/returnFocus";
import { fire, listen } from "@/lib/scoped";
import { takeSharedFilesFor } from "@/lib/share/offerSharedFiles";
import { steadyAtom } from "@/lib/steadyAtom";
import { type LibraryPlace, makeLibraryAddress } from "./address";
import { makeLibraryPage } from "./index";

/** Which library page: every place is written the same way, so equal ones are one. */
export const placeOf = ({ folderId, view }: LibraryPlace): LibraryPlace =>
  folderId === undefined ? { view } : { folderId, view };

const CARD_FRAME = "[data-card-frame]";
const cardGone = Effect.sync(
  () => document.querySelector(CARD_FRAME) === null
).pipe(
  Effect.repeat({
    schedule: Schedule.spaced("16 millis"),
    until: (gone) => gone,
  })
);

const makeScreen = (
  get: Atom.AtomContext,
  store: AppStore,
  place: LibraryPlace
) => {
  const { registry } = store;
  const address = makeLibraryAddress(registry, place);
  const page = makeLibraryPage(store, registry.get(address.inputAtom), () => ({
    navigateView: address.navigateView,
    readUrl: address.readUrl,
    switchCard: address.switchCard,
    writeUrl: address.writeUrl,
  }));
  const gridFocus = makeGridFocus();
  /** What had the focus before the open card took it. */
  let focused: HTMLElement | null = null;
  let openCardId = registry.get(address.inputAtom).selectedCardId;
  // The page and its URL move together, before anything draws them.
  get.subscribe(address.inputAtom, (input) => {
    // Beside the library, another card can be opened from it while one is.
    if (
      input.selectedCardId !== null &&
      input.selectedCardId !== openCardId &&
      (openCardId === null || !document.activeElement?.closest(CARD_FRAME))
    ) {
      focused = focusedElement();
    }
    openCardId = input.selectedCardId;
    page.update(input);
  });
  const gridIdsAtom = steadyAtom((read) =>
    read(page.viewAtom)
      .body.grid.cards.map(({ id }) => id as string)
      .filter((id) => !isOptimisticCard(id))
  );
  const follow = <A, E, R>(
    atom: Atom.Atom<A>,
    act: (now: A) => Effect.Effect<unknown, E, R>
  ) =>
    Atom.toStream(atom).pipe(
      Stream.changes,
      Stream.runForEach(act),
      Effect.forkScoped({ startImmediately: true })
    );

  const cardIdAtom = Atom.make(
    (read) => read(address.inputAtom).selectedCardId
  );
  /**
   * Text pasted on the page, where nothing is being written, is saved or
   * opens in a new note. Files are the drop zone's.
   */
  const takePastes = Effect.gen(function* () {
    const services = yield* Effect.context<AppServices>();
    yield* listen(document, "paste", (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (
        event.defaultPrevented ||
        !text.trim() ||
        event.clipboardData?.files.length ||
        isTypingTarget(event.target) ||
        isOverlayOpen()
      ) {
        return;
      }
      event.preventDefault();
      fire(Effect.provideContext(savePasted(text), services));
    });
  });
  let closing: string | null = null;
  /**
   * Gives the focus back after a card. Its dialog or the outline before it
   * can be closing, or be gone before it says it closed, so this waits until
   * neither is on the page.
   */
  const followCard = (cardId: string | null) => {
    const left = closing;
    closing = cardId;
    return cardId !== null || left === null
      ? Effect.void
      : Effect.andThen(
          cardGone,
          Effect.suspend(() => {
            const deck = registry.get(page.viewAtom).revisit.open;
            // Someone writing or searching beside the card stays there.
            if (!deck && isTypingTarget(document.activeElement)) {
              return Effect.void;
            }
            if (!(deck ? focusRevisitDeck() : gridFocus.returnTo(left))) {
              // A card unpinned while it was open left the row for the grid.
              giveFocusBack(
                focused?.isConnected ? focused : cardElement(document, left)
              );
            }
            focused = null;
            // The grid can be about to change under it: a tag that hides the
            // card, or a list still on its way.
            return deck
              ? Effect.void
              : focusOnceLost(
                  () => cardElement(document, left) ?? gridTabStop()
                );
          })
        );
  };

  return {
    address,
    /** Moves the focus from the open card to its tile, before it closes. */
    focusTile: () => {
      if (openCardId && document.activeElement?.closest(CARD_FRAME)) {
        cardElement(document, openCardId)?.focus({ preventScroll: true });
      }
    },
    gridFocus,
    page,
    /** What follows from the page while it's open. */
    run: Effect.all(
      [
        page.run,
        Atom.toStream(cardIdAtom).pipe(
          Stream.changes,
          Stream.switchMap((id) => Stream.fromEffectDrain(followCard(id))),
          Stream.runDrain,
          Effect.forkScoped
        ),
        follow(gridIdsAtom, (ids) => Effect.sync(() => gridFocus.shows(ids))),
        address.draft ? addSharedText(address.draft) : Effect.void,
        // Before the new note opens, which takes the share out of the URL.
        follow(address.sharedFilesAtom, takeSharedFilesFor),
        follow(address.focusComposerAtom, (asked) =>
          asked
            ? Effect.andThen(address.focusedComposer, openNewNote)
            : Effect.void
        ),
        place.view === "trash" ? Effect.void : takePastes,
      ],
      { discard: true }
    ).pipe(
      Effect.provideContext(
        Context.make(AtomRegistry.AtomRegistry, registry).pipe(
          Context.add(StoreService, store)
        )
      )
    ),
    /** What the screen draws. */
    shownAtom: Atom.readable((read) => {
      const { selectedCardId } = read(address.inputAtom);
      const before = Option.getOrNull(
        read.self<{ readonly showsCards: boolean }>()
      );
      return {
        ...read(page.viewAtom),
        cardId: selectedCardId,
        openCard: address.openCard,
        /** A card was open here, so its dialog is drawn from then on. */
        showsCards: selectedCardId !== null || before?.showsCards === true,
        switchCard: address.switchCard,
      };
    }),
  };
};

export type LibraryScreenState = ReturnType<typeof makeScreen>;

/** One library page while it's open, by its `placeOf`. */
export const screenAtom = Atom.family((place: LibraryPlace) =>
  Atom.readable((get): LibraryScreenState | null => {
    const store = get(appStoreAtom);
    return store ? makeScreen(get, store, place) : null;
  })
);

export const shownAtom = Atom.family((place: LibraryPlace) =>
  Atom.make((get) => {
    const screen = get(screenAtom(place));
    return screen && get(screen.shownAtom);
  })
);
